import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import type { PackingList } from '../control-centre/features';
import { payableOrderTotalSql } from '../db/repositories/platform-service-fee';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { digestFormRequest } from '../forms/client-submission';
import { offerGuard } from '../products/offer-support';
import { guestReceiptMatchSql } from './receipt-access';
import {
  canAnswerPacking,
  canRequestPacking,
  packingChoices,
  packingOpen,
  packingReasons,
  type PackingAction,
  type PackingChoice,
  type PackingReason,
  type PackingView,
} from './packing-options';

export class PackingChangeError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

type Identity = { id: string; authSubject: string };
export type PackingActor =
  | {
      role: 'customer';
      customer: Identity | null;
      receiptTokenHash: string | null;
    }
  | ({ role: 'seller' | 'staff' } & Identity);
type Command = {
  sellerId: string;
  previousId: string | null;
  action: PackingAction;
  totalPaisa?: number;
  responseHours?: number;
  choice?: PackingChoice;
  reason?: PackingReason;
};
type Source = {
  orderId: string;
  sellerId: string;
  portionId: string;
  total: number;
  version: number;
  eligible: number;
  cancelled: number;
  id: string | null;
  action: PackingAction | null;
  at: number;
  note: string | null;
  scope: string | null;
  revision: number | null;
  expiresAt: number | null;
  now: number;
};
type Detail = {
  choice: PackingChoice;
  total: number;
  request: string;
  reason?: PackingReason;
};

const eventFilter =
  "e.kind='followup' AND e.case_id IS NULL AND e.source_key LIKE 'packing-change:%'";
// Correlated against an already scoped order_response_portions row named p.
export const latestPackingEventSql = `SELECT e.id FROM order_response_events e WHERE e.portion_id=p.id AND e.order_id=p.order_id AND ${eventFilter} ORDER BY e.case_revision DESC LIMIT 1`;
const scope = `i.order_id=p.order_id AND i.seller_id=p.seller_id AND i.fulfillment_status<>'cancelled'`;
const deadline = `SELECT MIN(h.review_due_at) FROM order_fulfillment_holds h JOIN order_items i ON i.id=h.order_item_id
  WHERE ${scope} AND h.source_type='packing_change' AND h.ended_at IS NULL`;
const successorKey = async (portionId: string, previousId: string | null) =>
  'packing-change:' + (await digestFormRequest([portionId, previousId]));

// Start only after actual release and before the first item is sealed or a
// courier is assigned. An unassigned pickup_requested job is a local shell.
// Reuse this predicate in the transaction, including on final confirmation.
export const sellerParcelChangeSql = (
  db: D1Database,
  hold: 'packing_change' | 'order_adjustment' = 'packing_change',
) => `o.status IN ('confirmed','packing','dispatched')
  AND (o.payment_mode='cod' OR (o.payment_mode='prepaid' AND o.payment_status='paid'
    AND EXISTS(SELECT 1 FROM manual_payment_windows w WHERE w.order_id=o.id AND w.paid_at IS NOT NULL
      AND w.released_at IS NOT NULL AND w.closed_at IS NULL)))
  AND NOT EXISTS(SELECT 1 FROM first_cod_reviews c WHERE c.order_id=o.id AND c.status<>'confirmed')
  AND NOT EXISTS(SELECT 1 FROM payments pay WHERE pay.order_id=o.id AND pay.provider='fonepay')
  AND NOT EXISTS(SELECT 1 FROM delivery_assignments d WHERE d.order_id=o.id)
  AND NOT EXISTS(SELECT 1 FROM shipping_jobs j LEFT JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
    WHERE j.order_id=o.id AND j.seller_id=p.seller_id AND j.direction='outbound'
      AND (j.status<>'pickup_requested' OR j.tracking_code IS NOT NULL OR sp.method IS NOT NULL OR sp.shipping_job_id IS NULL))
  AND EXISTS(SELECT 1 FROM order_items i WHERE ${scope})
  AND NOT EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_response_items r ON r.order_item_id=i.id
    WHERE ${scope} AND (i.fulfillment_status NOT IN ('confirmed','packing') OR r.portion_id IS NULL OR r.portion_id<>p.id
      OR EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id
        AND h.ended_at IS NULL AND h.source_type<>'${hold}')))
  AND s.status='approved' AND (o.customer_id IS NULL OR o.customer_id<>s.user_id)
  AND EXISTS(SELECT 1 FROM users u JOIN user_roles r ON r.user_id=u.id
    WHERE u.id=s.user_id AND u.status='active' AND r.role='seller')
  AND NOT EXISTS(SELECT 1 FROM seller_restrictions restriction WHERE restriction.seller_id=s.id
    AND restriction.obligation_mode<>'allow_existing' AND (restriction.mode='disabled'
      OR (restriction.mode='suspended' AND restriction.suspended_until>${checkoutCommitClock(db)})))
  AND NOT EXISTS(SELECT 1 FROM order_response_events decision WHERE decision.id=(${latestPackingEventSql})
    AND decision.case_state='offer' AND decision.actor_id<>s.user_id)`;
const from = `FROM order_response_portions p JOIN orders o ON o.id=p.order_id
  JOIN seller_profiles s ON s.id=p.seller_id`;
const unavailable = () =>
  new PackingChangeError(
    'Open this order again to check who can change the packing.',
    403,
  );

export function authority(actor: PackingActor) {
  if (actor.role === 'customer' && !actor.customer) {
    if (!actor.receiptTokenHash) throw unavailable();
    return {
      sql: guestReceiptMatchSql('o'),
      values: [actor.receiptTokenHash],
      actorId: null,
    };
  }
  const identity = actor.role === 'customer' ? actor.customer! : actor;
  if (!identity.authSubject)
    return { sql: '0=1', values: [], actorId: identity.id };
  const party =
    actor.role === 'customer'
      ? 'o.customer_id=u.id'
      : actor.role === 'seller'
        ? "s.user_id=u.id AND s.status='approved' AND (o.customer_id IS NULL OR o.customer_id<>u.id)"
        : `(o.customer_id IS NULL OR o.customer_id<>u.id) AND NOT EXISTS(SELECT 1 FROM order_items oi
         JOIN seller_profiles shop ON shop.id=oi.seller_id WHERE oi.order_id=o.id AND shop.user_id=u.id)`;
  return {
    sql: `EXISTS(SELECT 1 FROM users u JOIN user_roles role_row ON role_row.user_id=u.id
      WHERE HEX(u.id)=HEX(?) AND HEX(u.auth_subject)=HEX(?) AND u.status='active' AND role_row.role=? AND ${party})`,
    values: [
      identity.id,
      identity.authSubject,
      actor.role === 'staff' ? 'super_admin' : actor.role,
    ],
    actorId: identity.id,
  };
}

async function sources(
  db: D1Database,
  orderNumber: string,
  actor: PackingActor,
  sellerId?: string,
) {
  const auth = authority(actor);
  return (
    await db
      .prepare(`SELECT o.id AS orderId,p.seller_id AS sellerId,p.id AS portionId,
      (${deadline}) AS expiresAt,${checkoutCommitClock(db)} AS now,
      ${payableOrderTotalSql('o')} AS total,o.cancellation_version AS version,CASE WHEN ${sellerParcelChangeSql(db)} THEN 1 ELSE 0 END AS eligible,
      CASE WHEN o.status='cancelled' OR NOT EXISTS(SELECT 1 FROM order_items i WHERE ${scope}) THEN 1 ELSE 0 END AS cancelled,
      ev.id,ev.case_state AS action,ev.created_at AS at,ev.note,ev.scope_json AS scope,ev.case_revision AS revision
      ${from} LEFT JOIN order_response_events ev ON ev.id=(${latestPackingEventSql})
      WHERE o.order_number=? AND HEX(o.order_number)=HEX(?) AND p.operator_mode='seller' AND ${auth.sql}
        ${sellerId === undefined ? '' : 'AND HEX(p.seller_id)=HEX(?)'}`)
      .bind(
        orderNumber,
        orderNumber,
        ...auth.values,
        ...(sellerId === undefined ? [] : [sellerId]),
      )
      .all<Source>()
  ).results;
}

function detail(row: Pick<Source, 'note'>) {
  const parsed = row.note ? (JSON.parse(row.note) as Detail) : null;
  if (
    parsed &&
    (!Object.hasOwn(packingChoices, parsed.choice) ||
      !Number.isSafeInteger(parsed.total) ||
      !parsed.request)
  )
    throw unavailable();
  return parsed;
}

export async function readPackingChanges(
  db: D1Database,
  orderNumber: string,
  actor: PackingActor,
) {
  const views = new Map<string, PackingView>();
  for (const row of await sources(db, orderNumber, actor)) {
    const saved = detail(row);
    const policy =
      actor.role === 'customer' &&
      row.eligible &&
      canRequestPacking(row.action ?? undefined)
        ? await readControl(db, 'orderChanges', row.sellerId).catch(() => null)
        : null;
    const canAsk = !!policy?.enabled;
    if (!saved && !canAsk) continue;
    const previous =
      saved && row.id && row.action
        ? {
            id: row.id,
            action: row.action,
            choice: saved.choice,
            reason: saved.reason,
            at: row.at,
            ...(row.expiresAt !== null ? { expiresAt: row.expiresAt } : {}),
          }
        : null;
    views.set(row.sellerId, {
      sellerId: row.sellerId,
      previous,
      ...(actor.role === 'customer' ? { totalPaisa: row.total } : {}),
      canAsk,
      ...(policy?.enabled
        ? { responseHours: policy.setting.rule.responseHours }
        : {}),
      blocked:
        !row.eligible ||
        Boolean(
          packingOpen(row.action ?? undefined) &&
          saved &&
          (saved.total !== row.total ||
            row.expiresAt === null ||
            row.now >= row.expiresAt),
        ),
      cancelled: Boolean(row.cancelled),
    });
  }
  return views;
}

// The stored choice is an obligation even if new requests or the shop's
// optional checklist are paused. The revision travels with the packing proof.
export function packingListForParcel(
  checklist: PackingList | undefined,
  change?: { id: string; choice: PackingChoice; action: PackingAction } | null,
) {
  if (change?.action !== 'confirm') return checklist;
  return {
    revision: `${checklist?.revision ?? ''}:${change.id}`,
    checks: [
      ...(checklist?.checks ?? []),
      'Customer request · ' + packingChoices[change.choice],
    ],
  };
}

export function packingDecision(
  row: { id: string; action: PackingAction; note: string } | null,
) {
  if (packingOpen(row?.action))
    throw new PackingChangeError(
      'Packing is paused. Check the customer’s request first.',
    );
  const saved = row && detail(row);
  return row && saved
    ? { id: row.id, action: row.action, choice: saved.choice }
    : undefined;
}

export async function packingForPickup(
  db: D1Database,
  orderId: string,
  sellerId: string,
  checklist?: PackingList,
) {
  const selector = `SELECT (${latestPackingEventSql}) FROM order_response_portions p WHERE p.order_id=? AND p.seller_id=? AND p.operator_mode='seller'`;
  const row = await db
    .prepare(
      `SELECT id,case_state AS action,note FROM order_response_events WHERE id=(${selector})`,
    )
    .bind(orderId, sellerId)
    .first<{ id: string; action: PackingAction; note: string }>();
  return {
    checklist: packingListForParcel(checklist, packingDecision(row)),
    guards: () =>
      offerGuard(db, `COALESCE((${selector}),'')=?`, [
        orderId,
        sellerId,
        row?.id ?? '',
      ]),
  };
}

function parse(input: Record<string, unknown>, actor: PackingActor) {
  const fields = ['sellerId', 'previousId', 'action'];
  if (actor.role === 'customer' && input.action !== 'withdraw')
    fields.push('totalPaisa');
  if (input.action === 'ask') {
    fields.push('choice');
    // Omission preserves the digest and one-day promise of earlier forms.
    if (Object.hasOwn(input, 'responseHours')) fields.push('responseHours');
  }
  if (input.action === 'decline') fields.push('reason');
  const actions =
    actor.role === 'customer'
      ? ['ask', 'confirm', 'withdraw']
      : actor.role === 'seller'
        ? ['offer', 'decline']
        : ['decline'];
  if (
    Object.keys(input).some((k) => !fields.includes(k)) ||
    fields.some((k) => !Object.hasOwn(input, k)) ||
    typeof input.sellerId !== 'string' ||
    !input.sellerId ||
    input.sellerId.length > 191 ||
    (input.previousId !== null &&
      (typeof input.previousId !== 'string' ||
        !input.previousId ||
        input.previousId.length > 191)) ||
    typeof input.action !== 'string' ||
    !actions.includes(input.action) ||
    (fields.includes('totalPaisa') &&
      !Number.isSafeInteger(input.totalPaisa)) ||
    (fields.includes('responseHours') &&
      !Number.isSafeInteger(input.responseHours)) ||
    (fields.includes('choice') &&
      (typeof input.choice !== 'string' ||
        !Object.hasOwn(packingChoices, input.choice))) ||
    (fields.includes('reason') &&
      (typeof input.reason !== 'string' ||
        !Object.hasOwn(packingReasons, input.reason)))
  )
    throw new PackingChangeError(
      'Review the packing choice and try again.',
      400,
    );
  return Object.fromEntries(fields.map((key) => [key, input[key]])) as Command;
}

export async function changePacking(
  db: D1Database,
  orderNumber: string,
  actor: PackingActor,
  input: Record<string, unknown>,
) {
  const cmd = parse(input, actor);
  const auth = authority(actor);
  const staff =
    actor.role === 'staff'
      ? await staffMutationGuard(
          db,
          actor.id,
          'order.manage',
          PackingChangeError,
          'super_admin',
        )
      : null;
  const [row] = await sources(db, orderNumber, actor, cmd.sellerId);
  if (!row) throw unavailable();
  // A single immutable successor per previous event prevents competing decisions.
  const key = await successorKey(row.portionId, cmd.previousId);
  const digest = await digestFormRequest([actor.role, auth.actorId, cmd]);
  async function replay() {
    const old = await db
      .prepare(
        'SELECT note FROM order_response_events WHERE source_key=? AND portion_id=?',
      )
      .bind(key, row.portionId)
      .first<{ note: string }>();
    return !!old && JSON.parse(old.note).digest === digest;
  }
  if (await replay()) return;
  const before = cmd.action === 'ask' ? null : detail(row);
  const release = cmd.action === 'decline' || cmd.action === 'withdraw';
  if (
    row.cancelled ||
    cmd.previousId !== row.id ||
    !canAnswerPacking(row.action, cmd.action)
  )
    throw new PackingChangeError(
      'This request changed. Refresh the order to see the latest answer.',
    );
  if (
    before &&
    !release &&
    (row.expiresAt === null || row.now >= row.expiresAt)
  )
    throw new PackingChangeError(
      'Time is up for this request. Keep the original packing.',
    );
  if (
    !release &&
    (!row.eligible ||
      (before && before.total !== row.total) ||
      (actor.role === 'customer' && cmd.totalPaisa !== row.total))
  )
    throw new PackingChangeError(
      'The parcel or total changed. Check the order and keep the original packing.',
    );
  const control =
    cmd.action === 'ask'
      ? await readControl(db, 'orderChanges', cmd.sellerId)
      : null;
  if (control && !control.enabled)
    throw new PackingChangeError(
      'New packing requests are paused. This parcel will keep its usual packing.',
    );

  const responseHours = control?.setting.rule.responseHours ?? 24;
  if (control && (cmd.responseHours ?? 24) !== responseHours)
    throw new PackingChangeError(
      'The time to agree changed. Refresh the order and check the new time before asking.',
    );

  const eventId = crypto.randomUUID(),
    request = before?.request ?? eventId;
  const clock = checkoutCommitClock(db);
  const items = (
    await db
      .prepare(`SELECT i.id FROM order_items i WHERE i.order_id=? AND i.seller_id=?
      AND i.fulfillment_status<>'cancelled' ORDER BY i.id`)
      .bind(row.orderId, row.sellerId)
      .all<{ id: string }>()
  ).results;
  const ids = items.map((item) => item.id),
    savedScope = JSON.stringify(ids);
  if (!ids.length || (before && row.scope !== savedScope))
    throw new PackingChangeError('The items changed. Check the parcel again.');
  const statements = [
    db
      .prepare('UPDATE orders SET updated_at=updated_at WHERE id=?')
      .bind(row.orderId),
    ...(staff?.statements ?? []),
    ...offerGuard(
      db,
      `EXISTS(SELECT 1 ${from}
      WHERE p.id=? AND p.order_id=? AND p.seller_id=? AND p.operator_mode='seller'
        AND o.cancellation_version=? AND ${auth.sql} AND COALESCE((${latestPackingEventSql}),'')=?
        AND (SELECT COUNT(*) FROM order_items i WHERE ${scope})=?
        ${release ? '' : `AND ${sellerParcelChangeSql(db)} AND ${payableOrderTotalSql('o')}=?`})`,
      [
        row.portionId,
        row.orderId,
        row.sellerId,
        row.version,
        ...auth.values,
        row.id ?? '',
        ids.length,
        ...(release ? [] : [row.total]),
      ],
    ),
    db
      .prepare(`INSERT INTO order_response_events
      (id,portion_id,order_id,kind,scope_json,source_key,actor_id,note,created_at,case_state,case_revision)
      VALUES(?,?,?,'followup',?,?,?,?,${clock},?,?)`)
      .bind(
        eventId,
        row.portionId,
        row.orderId,
        savedScope,
        key,
        auth.actorId,
        JSON.stringify({
          request,
          choice: before?.choice ?? cmd.choice,
          total: before?.total ?? row.total,
          reason: cmd.reason,
          digest,
        }),
        cmd.action,
        (row.revision ?? 0) + 1,
      ),
  ];
  if (cmd.action === 'ask') {
    for (const id of ids)
      statements.push(
        db
          .prepare(`INSERT INTO order_fulfillment_holds
      (id,order_item_id,reason,source_type,source_id,imposed_by,prevents_preparation,prevents_handoff,started_at,review_due_at)
      SELECT ?,i.id,'customer_clarification','packing_change',ev.id,?,1,1,ev.created_at,ev.created_at+?
      FROM order_items i JOIN order_response_events ev ON ev.id=? AND ev.order_id=i.order_id
      WHERE i.id=? AND i.order_id=? AND i.seller_id=? AND i.fulfillment_status IN ('confirmed','packing')`)
          .bind(
            crypto.randomUUID(),
            auth.actorId,
            responseHours * 3600000,
            request,
            id,
            row.orderId,
            row.sellerId,
          ),
      );
  }
  statements.push(
    ...offerGuard(
      db,
      `(SELECT COUNT(*) FROM order_fulfillment_holds h JOIN order_items i ON i.id=h.order_item_id
    WHERE h.source_type='packing_change' AND h.source_id=? AND h.ended_at IS NULL AND i.order_id=? AND i.seller_id=?
      ${release ? '' : 'AND h.review_due_at>' + clock}
      AND i.fulfillment_status<>'cancelled')=?`,
      [request, row.orderId, row.sellerId, ids.length],
    ),
  );
  if (release || cmd.action === 'confirm')
    statements.push(
      db
        .prepare(`UPDATE order_fulfillment_holds SET ended_at=${clock},
      ended_by=?,release_reason=?,revision=revision+1 WHERE source_type='packing_change' AND source_id=? AND ended_at IS NULL`)
        .bind(
          auth.actorId,
          cmd.reason
            ? packingReasons[cmd.reason]
            : release
              ? 'Customer kept the original packing.'
              : 'Customer confirmed the packing change.',
          request,
        ),
    );
  statements.push(...(control?.guards() ?? []));
  try {
    await db.batch(statements);
  } catch (error) {
    if (await replay()) return;
    if (/constraint|guard|conflict|duplicate/i.test(String(error)))
      throw new PackingChangeError(
        'The order or access changed. Refresh and check the parcel again.',
      );
    throw error;
  }
}

// Release only this request, never a later request or a payment or safety hold.
// The same successor key also serializes expiry against a concurrent answer.
export async function expirePackingChanges(
  db: D1Database,
  limit: number,
  scope?: { orderId: string; portionId: string },
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new RangeError('Use a bounded response batch.');
  const clock = checkoutCommitClock(db);
  const due = (
    await db
      .prepare(`SELECT DISTINCT p.id AS portionId,p.order_id AS orderId,h.source_id AS request,
    ev.id,ev.note,ev.scope_json AS scope,ev.case_revision AS revision,first_event.created_at AS started
    FROM order_fulfillment_holds h JOIN order_response_events first_event ON first_event.id=h.source_id
    JOIN order_response_portions p ON p.id=first_event.portion_id AND p.order_id=first_event.order_id
    JOIN order_response_events ev ON ev.id=(${latestPackingEventSql})
    WHERE h.source_type='packing_change' AND h.ended_at IS NULL AND h.review_due_at<=${clock}
      AND ev.case_state IN ('ask','offer') AND first_event.case_state='ask'
      ${scope ? 'AND p.order_id=? AND p.id=?' : ''}
    ORDER BY started,p.id LIMIT ?`)
      .bind(...(scope ? [scope.orderId, scope.portionId] : []), limit)
      .all<{
        orderId: string;
        portionId: string;
        request: string;
        id: string;
        note: string;
        scope: string;
        revision: number;
      }>()
  ).results;
  for (const row of due) {
    const saved = detail(row);
    if (!saved || saved.request !== row.request) continue;
    const key = await successorKey(row.portionId, row.id);
    try {
      await db.batch([
        db
          .prepare('UPDATE orders SET updated_at=updated_at WHERE id=?')
          .bind(row.orderId),
        ...offerGuard(
          db,
          `EXISTS(SELECT 1 FROM order_response_portions p WHERE p.id=? AND p.order_id=?
          AND (${latestPackingEventSql})=?)
          AND (SELECT MIN(review_due_at) FROM order_fulfillment_holds WHERE source_type='packing_change'
            AND source_id=? AND ended_at IS NULL)<=${clock}`,
          [row.portionId, row.orderId, row.id, row.request],
        ),
        db
          .prepare(`INSERT INTO order_response_events
          (id,portion_id,order_id,kind,scope_json,source_key,note,created_at,case_state,case_revision)
          VALUES(?,?,?,'followup',?,?,?,${clock},'expire',?)`)
          .bind(
            crypto.randomUUID(),
            row.portionId,
            row.orderId,
            row.scope,
            key,
            JSON.stringify({
              request: row.request,
              choice: saved.choice,
              total: saved.total,
            }),
            row.revision + 1,
          ),
        db
          .prepare(`UPDATE order_fulfillment_holds SET ended_at=${clock},release_reason='The packing request expired.',
          revision=revision+1 WHERE source_type='packing_change' AND source_id=? AND ended_at IS NULL`)
          .bind(row.request),
      ]);
    } catch (error) {
      if (
        await db
          .prepare('SELECT 1 FROM order_response_events WHERE source_key=?')
          .bind(key)
          .first()
      )
        continue;
      if (
        !(await db
          .prepare(
            "SELECT 1 FROM order_fulfillment_holds WHERE source_type='packing_change' AND source_id=? AND ended_at IS NULL",
          )
          .bind(row.request)
          .first())
      )
        continue;
      throw error;
    }
  }
}

// Open requests stay reachable when the owner pauses new requests. Start from
// active holds, including orders outside the first page of the order list.
export async function packingInbox(db: D1Database, actor: PackingActor) {
  const auth = authority(actor);
  return (
    await db
      .prepare(`SELECT DISTINCT p.order_id AS orderId,p.seller_id AS sellerId,
      o.order_number AS orderNumber,i.seller_name_snapshot AS sellerName,ev.case_state AS action,first_event.created_at AS startedAt
    FROM order_fulfillment_holds h JOIN order_items i ON i.id=h.order_item_id
    JOIN order_response_items r ON r.order_item_id=i.id JOIN order_response_portions p ON p.id=r.portion_id
    JOIN orders o ON o.id=p.order_id JOIN seller_profiles s ON s.id=p.seller_id
    JOIN order_response_events ev ON ev.id=(${latestPackingEventSql})
    JOIN order_response_events first_event ON first_event.id=h.source_id
    WHERE h.source_type='packing_change' AND h.ended_at IS NULL AND p.operator_mode='seller'
      AND o.status<>'cancelled' AND i.fulfillment_status IN ('confirmed','packing') AND ${auth.sql}
      AND ev.case_state IN ('ask','offer') ORDER BY first_event.created_at,p.order_id,p.seller_id LIMIT 50`)
      .bind(...auth.values)
      .all<{
        orderId: string;
        sellerId: string;
        orderNumber: string;
        sellerName: string;
        action: 'ask' | 'offer';
        startedAt: number;
      }>()
  ).results;
}

export const noPackingHold = (
  parcel: boolean,
) => `NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h
  JOIN order_items i ON i.id=h.order_item_id WHERE i.order_id=? ${parcel ? 'AND i.seller_id=?' : ''}
    AND i.fulfillment_status<>'cancelled' AND h.source_type IN ('packing_change','warehouse_custody','warehouse_inventory','order_adjustment','custom_production') AND h.ended_at IS NULL)`;
