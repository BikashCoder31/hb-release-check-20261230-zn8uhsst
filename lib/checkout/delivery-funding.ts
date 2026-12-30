import { readControl } from '../control-centre/access';
import { allowed } from '../control-centre/features';
import { offerGuard } from '../products/offer-support';
import type { DeliveryOffer, DeliverySaving } from './delivery-offer';

export const subsidySource = 'platform-delivery-offer-v1';
const cursorKey = 'delivery:funding-cursor';
// Shipment allocations and their delivery snapshot are immutable together.
// Count once per order. Neither cancellations nor later policy changes refill it.
const totals = `SELECT COUNT(*) AS orders,
  COALESCE(SUM(json_extract(o.delivery_rate_snapshot_json,'$.subsidy.amountPaisa')),0) AS spentPaisa,
  COUNT(json_extract(o.delivery_rate_snapshot_json,'$.subsidy.amountPaisa')) AS funded
  FROM order_delivery_shipment_allocations a JOIN orders o ON o.id=a.order_id
  WHERE a.allocation_source=? AND a.shipment_ordinal=1`;
export async function readDeliveryFunding(db: D1Database) {
  const row = await db
    .prepare(`SELECT t.*, (SELECT value FROM marketplace_settings WHERE \`key\`=?) AS fundingOrder
    FROM (${totals}) t`)
    .bind(cursorKey, subsidySource)
    .first<{
      orders: number;
      spentPaisa: number;
      funded: number;
      fundingOrder: string | null;
    }>();
  const spentPaisa = Number(row?.spentPaisa),
    orders = Number(row?.orders);
  if (
    !row ||
    !Number.isSafeInteger(spentPaisa) ||
    !Number.isSafeInteger(orders) ||
    spentPaisa < orders ||
    Number(row.funded) !== orders ||
    (orders > 0 ? !row.fundingOrder : row.fundingOrder !== null)
  )
    throw new RangeError(
      'Check the delivery discount records before offering more help.',
    );
  const cursor = row.fundingOrder;
  const guards = () =>
    offerGuard(
      db,
      cursor === null
        ? 'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)'
        : 'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
      cursor === null ? [cursorKey] : [cursorKey, cursor],
    );

  // This single compare-and-swap serializes first use and competing buyers
  // across all shops, even across a budget edit. The receipts supply the total.
  function spend(id: string, amountPaisa: number, now: number) {
    const update =
      cursor === null
        ? db
            .prepare(
              'INSERT OR IGNORE INTO marketplace_settings (`key`,value,updated_by,updated_at) VALUES(?,?,NULL,?)',
            )
            .bind(cursorKey, id, now)
        : db
            .prepare(
              'UPDATE marketplace_settings SET value=?,updated_at=? WHERE `key`=? AND HEX(value)=HEX(?)',
            )
            .bind(id, now, cursorKey, cursor);
    return [
      update,
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM marketplace_settings WHERE \`key\`=? AND HEX(value)=HEX(?))
        AND EXISTS(SELECT 1 FROM (${totals}) t WHERE t.orders=? AND t.funded=t.orders AND t.spentPaisa=?)`,
        [cursorKey, id, subsidySource, orders + 1, spentPaisa + amountPaisa],
      ),
    ];
  }
  return { spentPaisa, orders, guards, spend };
}

export async function deliveryFundingPlan(
  db: D1Database,
  sellerIds: readonly string[],
  subtotalPaisa: number,
) {
  const control = await readControl(db, 'deliverySubsidy', sellerIds[0]);
  const { rule, revision } = control.setting;
  const eligible =
    revision &&
    control.enabled &&
    sellerIds.length &&
    sellerIds.every((id) => allowed(rule, id)) &&
    subtotalPaisa >= rule.deliveryMinimumRs! * 100;
  const funding = eligible ? await readDeliveryFunding(db) : undefined;
  const capPaisa = rule.deliveryCapRs! * 100,
    budgetPaisa = rule.deliveryBudgetRs! * 100;
  const offer: DeliveryOffer | undefined =
    revision && funding && funding.spentPaisa + capPaisa <= budgetPaisa
      ? { revision, capPaisa }
      : undefined;
  return {
    offer,
    guards(id: string, saving: DeliverySaving | undefined, now: number) {
      if (
        saving &&
        (!offer ||
          !funding ||
          saving.revision !== offer.revision ||
          saving.amountPaisa < 1 ||
          saving.amountPaisa > offer.capPaisa ||
          saving.amountPaisa > saving.grossPaisa)
      )
        throw new RangeError('Review the new delivery price.');
      return [
        ...(saving ? funding!.spend(id, saving.amountPaisa, now) : []),
        ...control.guards(),
      ];
    },
  };
}
