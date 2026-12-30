import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { offerGuard } from './offer-support';
import type { ProductionView } from './question-contract';
import {
  productSource,
  QuestionDenied,
  QuestionError,
  type QuestionActor,
  type Thread,
} from './question-source';

export const productionActions = [
  'work.offer',
  'work.link',
  'work.start',
  'work.stop',
  'work.change',
  'work.retract',
  'work.accept',
  'work.decline',
  'work.quality',
  'work.pass',
  'work.redo',
];
const hour = 3600000;
const unavailable =
  'Check the paid item and its current status. Open the order for help if it has changed.';
const active = "h.source_type='custom_production' AND h.ended_at IS NULL";

// A quote alone can never take payment or reserve stock. This first path links
// only a released made-to-order line at the already paid item total. Shipping,
// fees, earned amounts, identity, the original order and all tax entries stay put.
function matches(t: Thread, start: boolean) {
  const sql = `FROM order_items i JOIN orders o ON o.id=i.order_id
    JOIN order_response_items r ON r.order_item_id=i.id
    JOIN order_response_portions p ON p.id=r.portion_id AND p.order_id=o.id AND p.seller_id=i.seller_id
    JOIN seller_profiles s ON s.id=i.seller_id
    JOIN manual_payment_windows w ON w.order_id=o.id
    WHERE o.customer_id=? AND i.product_id=? AND i.seller_id=? AND s.user_id=? AND p.operator_mode='seller'
    AND o.payment_mode='prepaid' AND o.payment_status='paid' AND o.currency='NPR'
    AND w.paid_at IS NOT NULL AND w.released_at IS NOT NULL AND w.closed_at IS NULL
    AND o.status IN ('confirmed','packing','dispatched')
    AND i.made_to_order_snapshot=1 AND i.fulfillment_status='confirmed' AND r.progress_at IS NULL
    AND i.quantity=? AND i.line_total_paisa=?
    AND NOT EXISTS(SELECT 1 FROM delivery_assignments d WHERE d.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM shipping_jobs j LEFT JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
       WHERE j.order_id=o.id AND j.seller_id=i.seller_id AND j.direction='outbound'
       AND (j.status<>'pickup_requested' OR j.tracking_code IS NOT NULL OR sp.method IS NOT NULL OR sp.shipping_job_id IS NULL))
    AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id
      AND ((h.ended_at IS NULL AND NOT(h.source_type='custom_production' AND h.source_id=?))
      OR (h.source_type='custom_production' AND h.release_reason='Custom work passed the final check.')))
    ${start ? `AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.source_type='custom_production' AND h.source_id=?)` : ''}`;
  return {
    sql,
    values: [
      t.customer,
      t.product,
      t.seller,
      t.owner,
      t.quantity!,
      t.estimate! * 100,
      t.id,
      ...(start ? [t.id] : []),
    ],
  };
}
async function source(db: D1Database, t: Thread, now: number) {
  const control = await readControl(db, 'customProduction', t.seller, now);
  if (!control.enabled) return null;
  const item = await productSource(db, t.product, now);
  if (
    !item ||
    item.madeToOrder !== 1 ||
    item.seller !== t.seller ||
    item.owner !== t.owner ||
    item.version !== t.version
  )
    return null;
  return {
    responseHours: control.setting.rule.responseHours ?? 24,
    guards: [
      ...control.guards(),
      ...item.guards(),
      ...offerGuard(
        db,
        'EXISTS(SELECT 1 FROM products WHERE id=? AND made_to_order=1)',
        [t.product],
      ),
    ],
  };
}
export async function productionView(
  db: D1Database,
  actor: QuestionActor,
  t: Thread,
): Promise<ProductionView | undefined> {
  if (actor.role === 'staff') return;
  const work = t.work;
  if (work?.agreed) {
    if (work.stage === 'closed' || work.stage === 'checked')
      return { work, open: false };
    const hold = await db
      .prepare(
        `SELECT i.fulfillment_status AS status,h.ended_at AS ended,
      CASE WHEN h.revision=0 AND h.review_due_at<=${checkoutCommitClock(db)} THEN 1 ELSE 0 END AS late
      FROM order_fulfillment_holds h JOIN order_items i ON i.id=h.order_item_id
      WHERE h.source_type='custom_production' AND h.source_id=? AND h.order_item_id=?`,
      )
      .bind(t.id, work.agreed.item)
      .first<{ status: string; ended: number | null; late: number }>();
    if (
      !hold ||
      hold.status === 'cancelled' ||
      hold.ended !== null ||
      hold.late
    ) {
      const expired =
        hold && hold.status !== 'cancelled' && work.stage === 'requested';
      return {
        work: { ...work, stage: expired ? 'expired' : 'closed' },
        open: false,
      };
    }
    return {
      work,
      open:
        (work.stage === 'requested' || work.stage === 'making') &&
        (await readControl(db, 'customProduction', t.seller)).enabled,
    };
  }
  if (work?.stage === 'closed') return { work, open: false };
  const policy = await source(db, t, Date.now());
  const open = !!policy;
  if (!open && !work) return;
  if (!open || actor.role !== 'customer' || !work)
    return {
      work,
      open,
      responseHours: work?.responseHours ?? policy?.responseHours,
    };
  const { sql, values } = matches(t, true);
  // Order numbers are visible to the buyer only until the buyer accepts.
  const choices = (
    await db
      .prepare(
        `SELECT i.id,o.order_number AS number,i.sku_snapshot AS sku,i.line_total_paisa AS amount ${sql} ORDER BY o.created_at DESC,i.id LIMIT 50`,
      )
      .bind(...values)
      .all<{ id: string; number: string; sku: string; amount: number }>()
  ).results;
  return {
    work,
    open,
    choices: choices.map(({ id, number, sku, amount }) => ({
      id,
      order: number,
      sku,
      amount,
    })),
  };
}

export async function productionUpdate(
  db: D1Database,
  actor: QuestionActor,
  t: Thread,
  action: string,
  body: Record<string, unknown>,
  now: number,
  words: (value: unknown) => string,
) {
  if (
    actor.role === 'staff' ||
    t.topic !== 'custom' ||
    !t.estimate ||
    !t.reply ||
    !t.quantity ||
    t.customer === t.owner
  )
    throw new QuestionDenied();
  if (body.confirmed !== true)
    throw new QuestionError('Check the design and confirm your choice.', 400);
  const seller = actor.role === 'seller',
    work = t.work,
    clock = checkoutCommitClock(db),
    guards: D1PreparedStatement[] = [];
  let hours = 24;
  if (
    action === 'work.start' ||
    action === 'work.offer' ||
    action === 'work.link' ||
    action === 'work.change'
  ) {
    const access =
      action === 'work.change' || action === 'work.start'
        ? await readControl(db, 'customProduction', t.seller, now)
        : null;
    const permissions = access
      ? access.enabled
        ? {
            guards: access.guards(),
            responseHours: access.setting.rule.responseHours ?? 24,
          }
        : null
      : await source(db, t, now);
    if (!permissions)
      throw new QuestionError(
        'New custom work is paused or this product changed. Existing work can still finish.',
      );
    guards.push(...permissions.guards);
    hours = permissions.responseHours;
  }
  if (action === 'work.offer' && seller && !work) {
    t.work = {
      stage: 'offered',
      design: words(body.spec),
      responseHours: hours,
      changes: 0,
    };
    return { value: t, guards };
  }
  if (!work || ['checked', 'closed', 'expired'].includes(work.stage))
    throw new QuestionDenied();
  if (work.stage === 'offered' && action === 'work.stop') {
    work.stage = 'closed';
    return { value: t, guards };
  }
  const link =
    action === 'work.link' &&
    !seller &&
    work.stage === 'offered' &&
    !work.agreed;
  const item = link ? body.item : work.agreed?.item;
  if (typeof item !== 'string' || !item || item.length > 191)
    throw new QuestionDenied();
  const stop = action === 'work.stop' && work.stage === 'requested';
  const done = action === 'work.pass' && seller && work.stage === 'quality';
  const { sql, values } = matches(t, link);
  if (!stop) {
    const line = await db
      .prepare(
        `SELECT o.order_number AS number,i.sku_snapshot AS sku,i.line_total_paisa AS amount ${sql} AND i.id=?`,
      )
      .bind(...values, item)
      .first<{ number: string; sku: string; amount: number }>();
    if (
      !line ||
      (!link &&
        (line.number !== work.agreed?.order || line.sku !== work.agreed.sku))
    )
      throw new QuestionError(unavailable);
    guards.push(
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 ${sql} AND i.id=? AND o.order_number=? AND i.sku_snapshot=?)`,
        [...values, item, line.number, line.sku],
      ),
    );
    if (link) {
      const deadline = now + (work.responseHours ?? 24) * hour;
      work.stage = 'requested';
      work.agreed = {
        item,
        order: line.number,
        sku: line.sku,
        amount: line.amount,
        deadline,
      };
      guards.push(
        ...offerGuard(db, `${clock}<?`, [deadline]),
        db
          .prepare(`INSERT INTO order_fulfillment_holds(id,order_item_id,reason,source_type,source_id,imposed_by,prevents_preparation,prevents_handoff,started_at,review_due_at)
       VALUES(?,?,'customer_clarification','custom_production',?,?,1,1,${clock},?)`)
          .bind(crypto.randomUUID(), item, t.id, actor.id, deadline),
      );
      return { value: t, guards };
    }
  }
  const early = work.stage === 'requested';
  const hold = `SELECT 1 FROM order_fulfillment_holds h WHERE ${active} AND h.source_id=? AND h.order_item_id=? AND h.revision=?${early ? ' AND h.review_due_at>' + clock : ''}`;
  const bind = [t.id, item, early ? 0 : 1];
  if (
    !(await db
      .prepare(hold)
      .bind(...bind)
      .first())
  )
    throw new QuestionError(unavailable);
  guards.push(...offerGuard(db, `EXISTS(${hold})`, bind));
  if (stop || done) {
    work.stage = stop ? 'closed' : 'checked';
    guards.push(
      db
        .prepare(`UPDATE order_fulfillment_holds SET ended_at=${clock},ended_by=?,release_reason=?,revision=revision+1
      WHERE source_type='custom_production' AND source_id=? AND order_item_id=? AND ended_at IS NULL`)
        .bind(
          actor.id,
          done
            ? 'Custom work passed the final check.'
            : 'Custom work declined. Keep the original order.',
          t.id,
          item,
        ),
    );
  } else if (early && seller && action === 'work.start') {
    work.stage = 'making';
    guards.push(
      db
        .prepare(
          `UPDATE order_fulfillment_holds SET revision=1 WHERE source_type='custom_production' AND source_id=? AND order_item_id=? AND revision=0 AND ended_at IS NULL`,
        )
        .bind(t.id, item),
    );
  } else if (action === 'work.change' && work.stage === 'making') {
    const design = words(body.spec);
    if (design === work.design)
      throw new QuestionError('Explain what needs to change.', 400);
    work.pending = { by: actor.role, design };
    work.stage = 'change';
  } else if (
    work.stage === 'change' &&
    work.pending &&
    (work.pending.by === actor.role
      ? action === 'work.retract'
      : ['work.accept', 'work.decline'].includes(action))
  ) {
    if (action === 'work.accept') {
      work.design = work.pending.design;
      work.changes++;
    }
    delete work.pending;
    work.stage = 'making';
  } else if (seller && action === 'work.quality' && work.stage === 'making')
    work.stage = 'quality';
  else if (seller && action === 'work.redo' && work.stage === 'quality')
    work.stage = 'making';
  else throw new QuestionDenied();
  return { value: t, guards };
}

// Expiry is conditional on the original unaccepted request. Starting production
// changes its revision in the same batch and makes expiry inapplicable.
export async function expireProductionRequests(
  db: D1Database,
  limit: number,
  scope?: { orderId: string; portionId: string },
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new RangeError('Choose up to 200 requests.');
  const clock = checkoutCommitClock(db);
  const rows = (
    await db
      .prepare(`SELECT h.id FROM order_fulfillment_holds h JOIN order_response_items r ON r.order_item_id=h.order_item_id
    JOIN order_items i ON i.id=h.order_item_id WHERE ${active} AND h.revision=0 AND h.review_due_at<=${clock}
    ${scope ? 'AND i.order_id=? AND r.portion_id=?' : ''} ORDER BY h.review_due_at,h.id LIMIT ?`)
      .bind(...(scope ? [scope.orderId, scope.portionId] : []), limit)
      .all<{ id: string }>()
  ).results;
  if (rows.length)
    await db.batch(
      rows.map((row) =>
        db
          .prepare(`UPDATE order_fulfillment_holds SET ended_at=${clock},revision=revision+1,
    release_reason='The shop did not accept custom work in time.' WHERE id=? AND source_type='custom_production' AND revision=0 AND ended_at IS NULL AND review_due_at<=${clock}`)
          .bind(row.id),
      ),
    );
}
