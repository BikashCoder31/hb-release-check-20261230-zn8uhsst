import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import {
  nativeCommandProvenance,
  withNativeFormLoad,
} from '../operations/native-form-health';
import { commandReceipt } from '../workflows/contracts';

export class WarehouseBillError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 = 409,
  ) {
    super(message);
  }
}

type Lot = {
  lotId: string;
  sellerId: string;
  ownerId: string;
  shop: string;
  name: string;
  receipt: string;
  quantity: number;
  since: number;
  revision: string;
};
type Quote = Omit<Lot, 'revision'> & { amountPaisa: number };
type Owner = { userId: string; sellerId: string };
type BillRow = {
  quote: string;
  decision: 'warehouse.accept' | 'warehouse.decline' | null;
  decidedAt: number | null;
  creditedAt: number | null;
  creditedBy: string | null;
};
export type WarehouseBill = Omit<Quote, 'ownerId'> & Omit<BillRow, 'quote'>;
const subjectType = 'warehouse_fee';
const changed = 'The fee or receipt changed. Refresh and check the bill again.';
const forbidden = () =>
  new WarehouseBillError('Reopen the bill from your own account.', 403);

// Created in the same transaction as the intake. Historical and free lots
// never gain a charge, including after a later rate increase.
export async function quoteWarehouseFee(
  db: D1Database,
  actorId: string,
  lot: Lot,
  amountPaisa: number,
) {
  const {
    revision,
    lotId,
    sellerId,
    ownerId,
    shop,
    name,
    receipt,
    quantity,
    since,
  } = lot;
  const quote: Quote = {
    lotId,
    sellerId,
    ownerId,
    shop,
    name,
    receipt,
    quantity,
    since,
    amountPaisa,
  };
  const result = await commandReceipt(
    db,
    {
      actorId,
      requestId: 'whq:' + lotId,
      expectedRevision: revision,
      now: since,
    },
    { action: 'warehouse.quote', subjectType, subjectId: sellerId },
    quote,
  );
  if (result.replayed) throw new WarehouseBillError(changed);
  return result.insert(quote);
}

const source = `SELECT q.command_result_json AS quote,d.action AS decision,
 d.created_at AS decidedAt,c.created_at AS creditedAt,u.display_name AS creditedBy
 FROM audit_logs q
 LEFT JOIN audit_logs d ON d.subject_type=q.subject_type AND d.subject_id=q.subject_id
   AND d.command_key IS NOT NULL AND d.request_id=REPLACE(q.request_id,'whq:','whd:')
   AND d.action IN ('warehouse.accept','warehouse.decline')
 LEFT JOIN audit_logs c ON c.subject_type=q.subject_type AND c.subject_id=q.subject_id
   AND c.command_key IS NOT NULL AND c.request_id=REPLACE(q.request_id,'whq:','whc:')
   AND c.action='warehouse.credit'
 LEFT JOIN users u ON u.id=c.actor_id
 WHERE q.subject_type='warehouse_fee' AND q.action='warehouse.quote' AND q.command_key IS NOT NULL`;
const ownerSql = `EXISTS(SELECT 1 FROM seller_profiles s JOIN users u ON u.id=s.user_id
  JOIN user_roles r ON r.user_id=u.id AND r.role='seller'
  WHERE HEX(s.id)=HEX(?) AND HEX(u.id)=HEX(?) AND s.status='approved' AND u.status='active')`;

export async function warehouseBills(
  db: D1Database,
  viewer: Owner | { staff: string },
) {
  const staff = 'staff' in viewer;
  if (staff)
    await staffMutationGuard(
      db,
      viewer.staff,
      'order.manage',
      WarehouseBillError,
      'super_admin',
    );
  return withNativeFormLoad(
    db,
    [staff ? 'staff.warehouse-credit' : 'seller.warehouse-fee'],
    async () => {
      const filter = staff ? '' : ' AND q.subject_id=? AND ' + ownerSql;
      const rows = await db
        .prepare(source + filter + ' ORDER BY q.created_at DESC,q.id')
        .bind(
          ...(staff ? [] : [viewer.sellerId, viewer.sellerId, viewer.userId]),
        )
        .all<BillRow>();
      const bills: WarehouseBill[] = [];
      for (const { quote, ...row } of rows.results) {
        const { ownerId, ...snapshot } = JSON.parse(quote) as Quote;
        if (
          !staff &&
          (ownerId !== viewer.userId || snapshot.sellerId !== viewer.sellerId)
        )
          continue;
        bills.push({
          ...snapshot,
          ...row,
          creditedBy: staff ? row.creditedBy : null,
        });
      }
      return bills;
    },
  );
}

async function canBill(db: D1Database, sellerId: string, now: number) {
  const access = await readControl(db, 'warehouseBilling', sellerId, now);
  if (!access.enabled || !access.setting.rule.storageFeePaisa) return null;
  const available = `NOT EXISTS(SELECT 1 FROM seller_restrictions sr
      WHERE sr.seller_id=? AND (sr.mode='disabled' OR (sr.mode='suspended' AND sr.suspended_until>${checkoutCommitClock(db)})))`;
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + available)
      .bind(sellerId)
      .first())
  )
    return null;
  const { warehouseReadiness } = await import('./warehouse-inventory');
  const station = await warehouseReadiness(db, now);
  return station.ready
    ? () => [
        ...access.guards(),
        ...station.guards(),
        ...offerGuard(db, available, [sellerId]),
      ]
    : null;
}

async function billingClock(db: D1Database) {
  return Number(
    (await db
      .prepare('SELECT ' + checkoutCommitClock(db) + ' AS now')
      .first<{ now: number }>())!.now,
  );
}
export async function sellerWarehouseBills(db: D1Database, viewer: Owner) {
  const bills = await warehouseBills(db, viewer);
  const enabled =
    bills.some((row) => !row.decision) &&
    !!(await canBill(db, viewer.sellerId, await billingClock(db)).catch(
      () => null,
    ));
  return { bills, enabled };
}

// Each lot has at most one owner's decision and one full credit. Records use
// immutable command receipts. No ledger transfer or payout adjustment is made.
export async function decideWarehouseBill(
  db: D1Database,
  viewer: Owner | { staff: string },
  input: Record<string, unknown>,
) {
  const { action, lotId, amountPaisa, confirmed } = input;
  const credit = action === 'credit';
  if (
    (!credit && action !== 'accept' && action !== 'decline') ||
    confirmed !== true ||
    typeof lotId !== 'string' ||
    !/^[a-f0-9]{32}$/.test(lotId) ||
    typeof amountPaisa !== 'number' ||
    !Number.isSafeInteger(amountPaisa) ||
    amountPaisa < 1 ||
    Object.keys(input).some(
      (k) =>
        !['action', 'lotId', 'confirmed', 'amountPaisa'].includes(k) &&
        !(credit && k === 'reason'),
    )
  )
    throw new WarehouseBillError(
      'Check the receipt and confirm your choice.',
      400,
    );
  const reason =
    credit && typeof input.reason === 'string' ? input.reason.trim() : '';
  if (
    credit &&
    (reason.length < 4 || reason.length > 240 || /\p{Cc}/u.test(reason))
  )
    throw new WarehouseBillError('Give a short reason for the credit.', 400);
  const staff = 'staff' in viewer;
  if (credit !== staff) throw forbidden();
  const actorId = staff ? viewer.staff : viewer.userId;
  const guards = staff
    ? (
        await staffMutationGuard(
          db,
          actorId,
          'order.manage',
          WarehouseBillError,
          'super_admin',
        )
      ).statements
    : offerGuard(db, ownerSql, [viewer.sellerId, viewer.userId]);
  const target = 'whq:' + lotId;
  const where =
    ' AND q.request_id=?' +
    (staff ? '' : ' AND q.subject_id=? AND ' + ownerSql);
  const args = staff
    ? [target]
    : [target, viewer.sellerId, viewer.sellerId, actorId];
  const row = await db
    .prepare(source + where)
    .bind(...args)
    .first<BillRow>();
  if (!row) throw forbidden();
  const quote = JSON.parse(row.quote) as Quote;
  if (
    (staff && actorId === quote.ownerId) ||
    (!staff &&
      (quote.ownerId !== actorId || quote.sellerId !== viewer.sellerId))
  )
    throw forbidden();
  if (quote.amountPaisa !== amountPaisa || quote.lotId !== lotId)
    throw new WarehouseBillError(changed);
  const now = await billingClock(db);
  const requestId = (credit ? 'whc:' : 'whd:') + lotId;
  const provenance = await nativeCommandProvenance(
    db,
    'warehouse.' + action,
    target,
  );
  const receipt = () =>
    commandReceipt(
      db,
      { actorId, requestId, now, expectedRevision: target },
      {
        action: 'warehouse.' + action,
        subjectType,
        subjectId: quote.sellerId,
        ...(reason ? { auditReason: reason } : {}),
      },
      input,
      provenance,
    ).catch((error: unknown) => {
      if (String(error).includes('different command content'))
        throw new WarehouseBillError(changed);
      throw error;
    });
  const prior = await receipt();
  if (prior.replayed) return prior.result;
  if (
    row.creditedAt !== null ||
    (credit ? row.decision !== 'warehouse.accept' : row.decision !== null)
  )
    throw new WarehouseBillError(changed);
  if (action === 'accept') {
    const ready = await canBill(db, quote.sellerId, now);
    if (!ready)
      throw new WarehouseBillError(
        'New bills are paused. You can still decline this fee.',
        403,
      );
    guards.push(...ready());
  }
  const result = { action, amountPaisa, lotId, at: now, reason };
  try {
    await db.batch([
      // Serialize credits by different staff members against the same lot.
      db
        .prepare('UPDATE marketplace_settings SET value=value WHERE `key`=?')
        .bind('storage:lot:' + lotId),
      ...offerGuard(
        db,
        'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)',
        ['storage:lot:' + lotId],
      ),
      ...offerGuard(
        db,
        'EXISTS(' +
          source +
          where +
          ' AND HEX(q.command_result_json)=HEX(?) AND c.id IS NULL AND ' +
          (credit ? "d.action='warehouse.accept'" : 'd.id IS NULL') +
          ')',
        [...args, row.quote],
      ),
      ...guards,
      prior.insert(result),
    ]);
    return result;
  } catch (error) {
    const retry = await receipt();
    if (retry.replayed) return retry.result;
    if (/constraint|guard|duplicate/i.test(String(error)))
      throw new WarehouseBillError(changed);
    throw error;
  }
}
