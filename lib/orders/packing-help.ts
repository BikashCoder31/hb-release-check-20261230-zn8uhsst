import { createHash } from 'node:crypto';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { independentOrderItemSql } from '../payments/company-owned';
import { offerGuard } from '../products/offer-support';
import { releasedSellerOrder } from './packing-slip';
import { latestPackingEventSql } from './packing-change';

type Actor = { role: 'staff' | 'seller'; id: string; authSubject: string };
type Event = {
  id: string;
  action: 'invite' | 'revoke' | 'start';
  note: string;
  revision: number;
  at: number;
  expires: number | null;
  actor: string;
};
type Line = {
  id: string;
  stamp: string;
  eligible: number;
  name: string;
  quantity: number;
};
export type HelpView = {
  sellerId: string;
  revision: string;
  action: Event['action'] | null;
  expires: number | null;
  history: Pick<Event, 'action' | 'at' | 'actor'>[];
  lines: { name: string; quantity: number }[];
};
export class PackingHelpConflict extends Error {}
const expired = () =>
  new PackingHelpConflict(
    'This order or the permission changed. Refresh before trying again.',
  );
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const historyFilter =
  "e.kind='followup' AND e.case_id IS NULL AND e.source_key LIKE 'packing-help:%'";

// One invitation covers one unchanged seller portion for up to twelve hours.
// A new policy decision, selection, owner or packing instruction ends its use.
export async function packingHelp(
  db: D1Database,
  actor: Actor,
  orderId: string,
  sellerId: string,
) {
  const staff = actor.role === 'staff';
  const clock = checkoutCommitClock(db);
  const auth = staff
    ? await staffMutationGuard(
        db,
        actor.id,
        'order.manage',
        PackingHelpConflict,
      )
    : null;
  const source = `FROM orders o JOIN order_response_portions p ON p.order_id=o.id AND p.operator_mode='seller'
 JOIN seller_profiles s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id
 JOIN users a ON a.id=? AND HEX(a.id)=HEX(?) AND HEX(a.auth_subject)=HEX(?) AND a.status='active'
 WHERE HEX(o.id)=HEX(?) AND HEX(s.id)=HEX(?) AND u.status='active' AND s.status='approved'
 AND EXISTS(SELECT 1 FROM user_roles sr WHERE sr.user_id=u.id AND sr.role='seller')
 AND ${
   staff
     ? `(o.customer_id IS NULL OR a.id<>o.customer_id)
 AND NOT EXISTS(SELECT 1 FROM order_items other JOIN seller_profiles shop ON shop.id=other.seller_id
 WHERE other.order_id=o.id AND shop.user_id=a.id)`
     : 'a.id=u.id'
 }`;
  const args = [actor.id, actor.id, actor.authSubject, orderId, sellerId];
  const portion = await db
    .prepare(`SELECT p.id,u.id AS owner,${clock} AS now ${source}`)
    .bind(...args)
    .first<{ id: string; owner: string; now: number }>();
  if (!portion) return null;
  const control = await readControl(
    db,
    'assistedPacking',
    sellerId,
    portion.now,
  );
  const history = (
    await db
      .prepare(
        `SELECT e.id,e.case_state AS action,e.note,e.case_revision AS revision,e.created_at AS at,e.expires_at AS expires,u.display_name AS actor
 FROM order_response_events e JOIN users u ON u.id=e.actor_id WHERE e.portion_id=? AND ${historyFilter} ORDER BY e.case_revision DESC LIMIT 10`,
      )
      .bind(portion.id)
      .all<Event>()
  ).results;
  const last = history[0];
  if (!control.enabled && !last) return null;
  const lineSource = `SELECT i.id,i.quantity,i.product_name_snapshot AS name,
 JSON_ARRAY(i.id,i.quantity,i.product_id,i.sku_snapshot,i.product_name_snapshot,i.line_total_paisa,r.revision,
   (SELECT e.id FROM order_response_events e WHERE e.id=(${latestPackingEventSql}))) AS stamp,
 CASE WHEN i.fulfillment_status='confirmed' AND r.released_at<=${clock} AND r.progress_at IS NULL AND r.exception_case_id IS NULL
 AND ${releasedSellerOrder(clock)} AND ${independentOrderItemSql('i')}
 AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.ended_at IS NULL)
 THEN 1 ELSE 0 END AS eligible
 FROM order_response_portions p JOIN orders o ON o.id=p.order_id JOIN seller_profiles s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id
 JOIN order_items i ON i.seller_id=s.id AND i.order_id=o.id
 LEFT JOIN order_response_items r ON r.order_item_id=i.id AND r.portion_id=p.id
 WHERE p.id=? AND i.fulfillment_status<>'cancelled' ORDER BY i.id`;
  const rows = (await db.prepare(lineSource).bind(portion.id).all<Line>())
    .results;
  const stamps = rows.map((row) => row.stamp);
  const snapshot = hash([
    portion.id,
    portion.owner,
    stamps,
    control.setting.revision,
    control.setting.rule,
  ]);
  const ready =
    control.enabled &&
    rows.length > 0 &&
    rows.length <= 60 &&
    rows.every((row) => row.eligible);
  const pending =
    last?.action === 'invite' &&
    last.expires !== null &&
    last.expires > portion.now;
  const invited = pending && last.note === snapshot;
  const action = staff
    ? ready && invited
      ? 'start'
      : null
    : pending
      ? 'revoke'
      : ready
        ? 'invite'
        : null;
  if (!action && !last) return null;
  const revision = hash([actor.id, action, snapshot, last?.id]);
  const view: HelpView = {
    sellerId,
    revision,
    action,
    expires: pending ? last.expires : null,
    history: history.map(({ action, at, actor }) => ({ action, at, actor })),
    lines:
      action && action !== 'revoke'
        ? rows.map(({ name, quantity }) => ({ name, quantity }))
        : [],
  };
  function prepare(submitted: unknown, expected: unknown) {
    if (!portion || !action || submitted !== action || expected !== revision)
      throw expired();
    const after = [
      ...(auth?.statements ?? []),
      ...offerGuard(db, `EXISTS(SELECT 1 ${source} AND p.id=? AND u.id=?)`, [
        ...args,
        portion.id,
        portion.owner,
      ]),
    ];
    const guards = [
      ...offerGuard(
        db,
        `COALESCE((SELECT MAX(e.case_revision) FROM order_response_events e WHERE e.portion_id=? AND ${historyFilter}),0)=?`,
        [portion.id, last?.revision ?? 0],
      ),
    ];
    if (action !== 'revoke') {
      after.push(...control.guards());
      guards.push(
        ...offerGuard(
          db,
          `(SELECT COUNT(*)=? AND MIN(CASE WHEN eligible=1 AND HEX(stamp) IN (${stamps.map(() => 'HEX(?)').join(',')}) THEN 1 ELSE 0 END)=1 FROM (${lineSource}) selected)`,
          [stamps.length, ...stamps, portion.id],
        ),
      );
    }
    if (action === 'start')
      after.push(...offerGuard(db, clock + '<?', [last.expires]));
    const itemIds = rows.map((row) => row.id);
    const id = crypto.randomUUID();
    const record = db
      .prepare(
        `INSERT INTO order_response_events(id,portion_id,order_id,kind,scope_json,source_key,actor_id,note,created_at,case_state,case_revision,expires_at)
   VALUES(?,?,?,'followup',?,?,?,?,${clock},?,?,${action === 'invite' ? clock + '+43200000' : 'NULL'})`,
      )
      .bind(
        id,
        portion.id,
        orderId,
        JSON.stringify(itemIds),
        'packing-help:' + hash([portion.id, last?.id]),
        actor.id,
        snapshot,
        action,
        (last?.revision ?? 0) + 1,
      );
    return { id, action, guards, after, record, itemIds, now: portion.now };
  }
  return { view, prepare };
}

export async function changePackingHelp(
  db: D1Database,
  actor: Actor,
  orderId: string,
  sellerId: string,
  action: unknown,
  revision: unknown,
) {
  const current = await packingHelp(db, actor, orderId, sellerId);
  if (!current) throw expired();
  const step = current.prepare(action, revision);
  try {
    if (step.action === 'start') {
      const { recordAssistedStart } = await import(
        '../db/repositories/fulfillment'
      );
      await recordAssistedStart(db, {
        actor,
        orderId,
        sellerId,
        revision: current.view.revision,
      });
    } else await db.batch([...step.guards, step.record, ...step.after]);
  } catch (error) {
    if (/constraint|guard|held/i.test(String(error))) throw expired();
    throw error;
  }
}
