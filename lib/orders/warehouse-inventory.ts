import { createHash } from 'node:crypto';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { allowed, prerequisites } from '../control-centre/features';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { buildCode39Barcode, buildQrSymbol } from '../documents/machine-codes';
import {
  nativeCommandProvenance,
  withNativeFormLoad,
} from '../operations/native-form-health';
import { independentOrderItemSql } from '../payments/company-owned';
import { canonicalJson } from '../portability/values';
import { offerGuard } from '../products/offer-support';
import { commandReceipt } from '../workflows/contracts';
import { releasedSellerOrder } from './packing-slip';
import { packedWeightSchemaAvailable } from '../shipping/packed-weight-storage';
import {
  packedWeightMaxGrams,
  packedWeightMinGrams,
} from '../shipping/packed-weight';
import { hasCourierBookingsTable, locations, place } from './parcel-custody';
import { quoteWarehouseFee, warehouseBills } from './warehouse-billing';

const formId = 'staff.warehouse-inventory';
const stationKey = 'storage:station';
const lotKey = (id: string) => 'storage:lot:' + id;
const changed = 'Stock, access or the order changed. Refresh and check again.';
export class InventoryError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 = 409,
  ) {
    super(message);
  }
}
class Restricted extends InventoryError {
  constructor() {
    super('Only Super Admin can manage warehouse stock.', 403);
  }
}
const authority = (db: D1Database, actor: string) =>
  staffMutationGuard(db, actor, 'order.manage', Restricted, 'super_admin');
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const currentTime = async (db: D1Database) =>
  Number(
    (await db
      .prepare('SELECT ' + checkoutCommitClock(db) + ' AS now')
      .first<{ now: number }>())!.now,
  );
const invalid = () =>
  new InventoryError('Check the action, quantity and receipt number.', 400);
type Product = {
  offerId: string;
  sellerId: string;
  ownerId: string;
  shop: string;
  sku: string;
  name: string;
  unit: string;
  units: number;
};
type Offer = Product & { revision: number; available: number };
type OrderLine = {
  itemId: string;
  orderNumber: string;
  offerId: string;
  sellerId: string;
  quantity: number;
  reservation: string;
  stage: string;
};
type Scan = {
  id: string;
  code: string;
  method: 'photo' | 'scanner';
  scannedAt: number;
};
type Handoff = { courierName: string; reference: string };
type Drill =
  | { stage: 'problem' }
  | (Scan & { stage: 'scanned' })
  | (Scan & Handoff & { stage: 'handed' })
  | (Scan & Handoff & { stage: 'tracked'; tracking: string });
type Station = {
  revision: string;
  courierName: string;
  reference: string;
  at: number;
  expires: number;
  // Earlier checks have no scan trail. Keep their original expiry.
  scan?: Scan & { tracking: string; returned: string };
};
type Progress = {
  revision: string;
  at: number;
  drill: Drill;
  previous: Station | null;
};
type StationValue = Station | Progress;
type Stage =
  | 'received'
  | 'checked'
  | 'stocked'
  | 'picked'
  | 'packed'
  | 'released'
  | 'returned'
  | 'lost';
type Lot = Product & {
  lotId: string;
  receipt: string;
  quantity: number;
  stage: Stage;
  placeId: string | null;
  revision: string;
  order: OrderLine | null;
  since: number;
};
const steps = [
  'check',
  'stock',
  'move',
  'pick',
  'pack',
  'release',
  'return',
  'loss',
  'fee',
] as const;
type Step = (typeof steps)[number];
const drillActions = [
  'scanPhoto',
  'scanReader',
  'handoff',
  'track',
  'back',
  'problem',
] as const;
type DrillAction = (typeof drillActions)[number];
type Action = 'receive' | 'test' | DrillAction | Step;
type RecordEntry = {
  id: string;
  action: Action;
  reference: string;
  note: string;
  from: string | null;
  to: string | null;
  amountPaisa: number | null;
  lot: Lot | null;
  station: Station | null;
  progress?: Progress;
};
const active = (lot: Lot) => !!lot.placeId;
const quantityMatches = (lot: Lot, line: OrderLine) =>
  line.sellerId === lot.sellerId &&
  line.offerId === lot.offerId &&
  line.quantity === lot.quantity;
const guardSnapshot = (db: D1Database, key: string, raw: string | null) =>
  raw === null
    ? offerGuard(
        db,
        'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)',
        [key],
      )
    : offerGuard(
        db,
        'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
        [key, raw],
      );
async function existing<T>(db: D1Database, key: string) {
  const raw =
    (
      await db
        .prepare('SELECT value FROM marketplace_settings WHERE `key`=?')
        .bind(key)
        .first<{ value: string }>()
    )?.value ?? null;
  let data: T | null = null;
  if (raw !== null) {
    try {
      data = JSON.parse(raw) as T;
    } catch (error) {
      // A new test can replace a damaged station record, keeping its exact
      // previous value in history. Never treat damaged stock as an empty lot.
      if (key !== stationKey) throw error;
    }
  }
  return {
    data,
    raw,
    guard: () => guardSnapshot(db, key, raw),
  };
}
function save(
  db: D1Database,
  key: string,
  isNew: boolean,
  value: unknown,
  actor: string,
  now: number,
) {
  return db
    .prepare(
      isNew
        ? 'INSERT INTO marketplace_settings(value,updated_by,updated_at,`key`) VALUES(?,?,?,?)'
        : 'UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=?',
    )
    .bind(JSON.stringify(value), actor, now, key);
}
// The operator confirms the physical steps. The server checks their order,
// the current label and the one-use courier references, never a live courier.
const day = 86400000;
const lifetime = 30 * day;
const nepalOffset = 20_700_000;
const nepalDay = (now: number) => Math.floor((now + nepalOffset) / day);
const drillKey = (courierName: string, reference: string, kind = '') =>
  'storage:drill:' +
  kind +
  hash([courierName.toUpperCase(), reference.toUpperCase()]).slice(0, 32);
type Directory = Awaited<ReturnType<typeof locations>>;
type StationRecord = Awaited<ReturnType<typeof existing<StationValue>>>;
type Verification = 'none' | 'earlier' | 'operator';

// Match the saved snapshot to both audit records. The previous pass may remain
// valid during a renewal, but only the newest snapshot can authorize work.
async function stationProof(
  db: D1Database,
  value: StationValue,
  now: number,
  latest: boolean,
) {
  if (
    !value ||
    typeof value !== 'object' ||
    !/^wh:[a-f0-9-]{36}$/.test(value.revision) ||
    !Number.isSafeInteger(value.at) ||
    value.at > now
  )
    return null;
  const raw = JSON.stringify(value);
  const conditions = [
    `a.subject_type='warehouse_inventory' AND a.subject_id='station' AND a.action='warehouse.inventory'
    AND a.request_id=? AND a.created_at=? AND a.command_digest IS NOT NULL AND a.command_key IS NOT NULL`,
  ];
  const params: unknown[] = [value.revision, value.at];
  if (latest) {
    conditions.push(`NOT EXISTS(SELECT 1 FROM audit_logs newer WHERE newer.subject_type='warehouse_inventory' AND newer.subject_id='station'
      AND newer.action='warehouse.inventory.saved' AND (newer.created_at>? OR HEX(newer.previous_json)=HEX(?)))`);
    params.push(value.at, raw);
  }
  function marker(key: string, id: string) {
    conditions.push(
      'EXISTS(SELECT 1 FROM marketplace_settings d WHERE d.`key`=? AND HEX(d.value)=HEX(?))',
    );
    params.push(key, JSON.stringify({ id }));
  }
  if ('drill' in value) {
    const d = value.drill;
    if (
      !d ||
      typeof d !== 'object' ||
      (d.stage !== 'problem' && !Number.isSafeInteger(d.scannedAt))
    )
      return null;
    if (d.stage === 'handed' || d.stage === 'tracked') {
      if (
        typeof d.courierName !== 'string' ||
        typeof d.reference !== 'string' ||
        (d.stage === 'tracked' && typeof d.tracking !== 'string')
      )
        return null;
      marker(drillKey(d.courierName, d.reference), d.id);
      if (d.stage === 'tracked')
        marker(drillKey(d.courierName, d.tracking, 'track:'), d.id);
    }
  } else {
    const { scan, courierName, reference, expires } = value;
    const start = scan?.scannedAt ?? value.at;
    if (
      (scan &&
        (typeof scan.tracking !== 'string' ||
          typeof scan.returned !== 'string')) ||
      typeof courierName !== 'string' ||
      typeof reference !== 'string' ||
      !Number.isSafeInteger(start) ||
      start > value.at ||
      expires !== start + lifetime ||
      value.at >= expires
    )
      return null;
    marker(drillKey(courierName, reference), scan?.id ?? value.revision);
    if (scan) {
      marker(drillKey(courierName, scan.tracking, 'track:'), scan.id);
      marker(drillKey(courierName, scan.returned, 'back:'), scan.id);
    }
  }
  const proof = `SELECT a.command_result_json AS receipt, s.next_json AS saved FROM audit_logs a
    JOIN audit_logs s ON s.id=a.request_id AND s.subject_type=a.subject_type AND s.subject_id=a.subject_id
      AND s.action='warehouse.inventory.saved' AND s.created_at=a.created_at
    WHERE ${conditions.join(' AND ')}`;
  const row = await db
    .prepare(proof)
    .bind(...params)
    .first<{ receipt: string; saved: string }>();
  if (!row) return null;
  try {
    const saved = JSON.parse(row.saved) as RecordEntry;
    if (
      canonicalJson(saved) !== row.receipt ||
      saved.id !== value.revision ||
      JSON.stringify(saved.progress ?? saved.station) !== raw
    )
      return null;
    if ('drill' in value) {
      const expected = {
        scanned:
          'method' in value.drill && value.drill.method === 'photo'
            ? 'scanPhoto'
            : 'scanReader',
        handed: 'handoff',
        tracked: 'track',
        problem: 'problem',
      } as const;
      if (saved.action !== expected[value.drill.stage]) return null;
    } else if (
      saved.action !== (value.scan ? 'back' : 'test') ||
      saved.reference !== (value.scan?.returned ?? value.reference)
    )
      return null;
  } catch {
    return null;
  }
  return () =>
    offerGuard(
      db,
      `EXISTS(${proof} AND HEX(a.command_result_json)=HEX(?) AND HEX(s.next_json)=HEX(?))`,
      [...params, row.receipt, row.saved],
    );
}

async function stationCheck(
  db: D1Database,
  station: StationRecord,
  now: number,
) {
  const value = station.data;
  const unknown = {
    pass: null,
    progress: null,
    guard: () => offerGuard(db, '0=1', []),
  };
  if (!value || JSON.stringify(value) !== station.raw) return unknown;
  const proof = await stationProof(db, value, now, true);
  if (!proof) return unknown;
  if (!('drill' in value)) return { pass: value, progress: null, guard: proof };
  const pass = value.drill.stage === 'problem' ? null : value.previous;
  const prior = pass && (await stationProof(db, pass, now, false));
  return {
    pass: prior ? pass : null,
    progress: value,
    guard: () => [...proof(), ...(prior ? prior() : [])],
  };
}

async function stationState(
  db: D1Database,
  directory: Directory,
  station: StationRecord,
  now: number,
  at = now,
) {
  const openBins = directory.data.bins.filter(
    (b) => b.enabled === true && b.id && b.site && b.bin,
  ).length;
  const { pass, progress, guard } = await stationCheck(db, station, now);
  const checked = !!pass && pass.expires > Math.max(at, now);
  const ready = checked && openBins > 0;
  const clock = checkoutCommitClock(db);
  const verification: Verification = !pass
    ? 'none'
    : pass.scan
      ? 'operator'
      : 'earlier';
  const drill = progress?.drill;
  const cutoff =
    drill && drill.stage !== 'problem' ? drill.scannedAt + lifetime : null;
  const due = cutoff && now < cutoff ? cutoff : null;
  const stage: Drill['stage'] | 'none' =
    drill && (drill.stage === 'problem' || due) ? drill.stage : 'none';
  return {
    ready,
    checked,
    openBins,
    stage,
    verification,
    due,
    expires: pass?.expires ?? null,
    pass,
    progress,
    guards: () =>
      ready && pass
        ? [
            ...directory.guard(),
            ...station.guard(),
            ...guard(),
            ...offerGuard(db, `${clock}>=? AND ${clock}<?`, [
              pass.at,
              pass.expires,
            ]),
          ]
        : offerGuard(db, '0=1', []),
  };
}
export async function warehouseReadiness(db: D1Database, at?: number) {
  const [directory, station, now] = await Promise.all([
    locations(db),
    existing<StationValue>(db, stationKey),
    currentTime(db),
  ]);
  const [
    { ready, checked, openBins, stage, verification, due, expires, guards },
    weightsReady,
  ] = await Promise.all([
    stationState(db, directory, station, now, at),
    packedWeightSchemaAvailable(db),
  ]);
  return {
    ready,
    checked,
    openBins,
    stage,
    verification,
    due,
    expires,
    guards,
    weightsReady,
  };
}
function sample(now: number, station: StationValue | null) {
  const revision = hash([nepalDay(now), station?.revision ?? null]);
  const code = 'TEST-' + revision.slice(0, 9).toUpperCase();
  return {
    revision,
    code,
    qr: buildQrSymbol(code),
    barcode: buildCode39Barcode(code),
  };
}
const sourceSql = (
  db: D1Database,
) => `SELECT x.id AS offerId,s.id AS sellerId,s.user_id AS ownerId,s.trading_name AS shop,
 p.name_en AS name,x.platform_sku AS sku,x.base_unit AS unit,x.units_per_offer AS units,
 k.available,k.revision FROM offer_stock k JOIN product_offer_identities x ON x.id=k.offer_id
 JOIN products p ON p.id=x.product_id JOIN seller_profiles s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id
 JOIN product_offer_heads hd ON hd.product_id=p.id AND hd.inventory_mapped=1
 JOIN product_offer_current c ON c.product_id=p.id AND c.offer_id=x.id AND c.version_id=hd.current_version_id
 WHERE k.available>0 AND p.made_to_order=0 AND k.needs_reconfirmation=0 AND k.paused=0 AND p.status='published' AND s.status='approved'
 AND NOT EXISTS(SELECT 1 FROM seller_participation_profiles sp WHERE sp.seller_id=s.id AND sp.participation_route='managed_maker')
 AND NOT EXISTS(SELECT 1 FROM seller_restrictions sr WHERE sr.seller_id=s.id AND (sr.mode='disabled' OR (sr.mode='suspended' AND sr.suspended_until>${checkoutCommitClock(db)})))
 AND NOT EXISTS(SELECT 1 FROM product_deletions d WHERE d.product_id=p.id)
 AND u.status='active' AND s.user_id<>? AND EXISTS(SELECT 1 FROM user_roles ur WHERE ur.user_id=u.id AND ur.role='seller')`;
// The warehouse can fulfil only an existing released line with an intact
// checkout reservation. It never allocates a second reservation, cancels,
// clears payment holds, advances seller steps or books a courier.
async function orderSql(db: D1Database) {
  const ncm = await hasCourierBookingsTable(db);
  const now = checkoutCommitClock(db);
  return `SELECT i.id AS itemId,o.order_number AS orderNumber,i.quantity,i.seller_id AS sellerId,
 v.offer_id AS offerId,v.id AS reservation,i.fulfillment_status AS stage
 FROM order_items i JOIN orders o ON o.id=i.order_id JOIN seller_profiles s ON s.id=i.seller_id
 JOIN users u ON u.id=s.user_id JOIN products p ON p.id=i.product_id AND p.seller_id=i.seller_id
 JOIN order_item_offer_snapshots q ON q.order_item_id=i.id AND q.legacy_mapping=0
 JOIN product_offer_identities x ON x.id=q.offer_id AND x.product_id=p.id
 JOIN offer_stock_reservations v ON v.id=q.reservation_id AND v.id=i.offer_reservation_id
 AND v.offer_id=q.offer_id AND v.version_id=q.version_id AND v.quantity=i.quantity AND v.state='reserved'
 JOIN offer_stock k ON k.offer_id=x.id AND k.reserved>=v.quantity
 JOIN order_response_items r ON r.order_item_id=i.id AND r.released_at<=${now}
 JOIN order_response_portions rp ON rp.id=r.portion_id AND rp.order_id=o.id AND rp.seller_id=s.id AND rp.operator_mode='seller'
 WHERE ${releasedSellerOrder(now)} AND ${independentOrderItemSql('i')}
 AND i.made_to_order_snapshot=0 AND i.fulfillment_status IN ('packing','ready_for_pickup') AND u.id<>? AND (o.customer_id IS NULL OR o.customer_id<>?)
 AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.ended_at IS NULL AND h.source_type<>'warehouse_inventory')
 AND NOT EXISTS(SELECT 1 FROM delivery_assignments d WHERE d.order_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM shipping_jobs j LEFT JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
   WHERE j.order_id=o.id AND j.seller_id=s.id AND j.direction='outbound' AND (
   j.status<>'pickup_requested' OR j.tracking_code IS NOT NULL OR j.pickup_window_start IS NOT NULL OR j.pickup_window_end IS NOT NULL
   OR sp.shipping_job_id IS NULL OR sp.method IS NOT NULL OR sp.rider_user_id IS NOT NULL OR sp.collected_paisa<>0
   ${ncm ? 'OR EXISTS(SELECT 1 FROM ncm_bookings booking WHERE booking.job_id=j.id)' : ''}
   OR EXISTS(SELECT 1 FROM shipping_jobs other WHERE other.order_id=j.order_id AND other.seller_id=j.seller_id
   AND other.direction='outbound' AND other.id<>j.id)))
 AND (i.fulfillment_status='packing' OR EXISTS(SELECT 1 FROM seller_parcel_weights w
   WHERE w.order_id=o.id AND w.seller_id=s.id AND w.recorded_by=s.user_id
   AND w.weight_grams BETWEEN ${packedWeightMinGrams} AND ${packedWeightMaxGrams}
   AND w.item_count=(SELECT COUNT(*) FROM order_items counted WHERE counted.order_id=o.id AND counted.seller_id=s.id AND counted.fulfillment_status<>'cancelled')
   AND EXISTS(SELECT 1 FROM order_item_status_events e JOIN order_items weighed ON weighed.id=e.order_item_id
     WHERE weighed.order_id=o.id AND weighed.seller_id=s.id AND e.to_status='ready_for_pickup'
     AND e.actor_id=w.recorded_by AND e.request_id=w.request_id AND e.created_at=w.recorded_at)))`;
}
const unassigned = ` AND i.fulfillment_status='packing' AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id
 AND h.source_type='warehouse_inventory' AND (h.ended_at IS NULL OR h.release_reason='Packed goods released.'))`;
const ownHold = ` AND EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.source_type='warehouse_inventory' AND h.source_id=? AND h.ended_at IS NULL)`;
const productKeys = (
  row: Offer,
  directory: string | null,
  station: StationValue | null,
  feePaisa: number,
) =>
  hash([
    feePaisa,
    directory,
    station?.revision,
    row.shop,
    row.name,
    row.sellerId,
    row.ownerId,
    row.offerId,
    row.sku,
    row.units,
    row.unit,
    row.available,
    row.revision,
  ]);
// A bin may be renamed before a worker submits the old shelf label.
const lotRevision = (
  lot: Lot,
  directory: string | null,
  station: StationValue | null,
) => hash([lot.revision, directory, station?.revision]);
function actions(lot: Lot, enabled: boolean, line: OrderLine | null): Step[] {
  if (!active(lot)) return [];
  if (lot.stage === 'lost') return ['return', 'fee'];
  const choices: Step[] = [];
  if (enabled) {
    if (lot.stage === 'received') choices.push('check');
    if (lot.stage === 'checked') choices.push('stock');
    if (lot.stage === 'stocked') choices.push('pick');
    if (lot.stage === 'picked' && line) choices.push('pack');
    choices.push('move');
  }
  // Pausing cannot trap physical goods. Only the seller's native readiness
  // (including the packing list and weight) permits an onward handoff.
  if (lot.stage === 'packed' && line?.stage === 'ready_for_pickup')
    choices.push('release');
  choices.push('return', 'loss', 'fee');
  return choices;
}
export async function inventoryWorkspace(db: D1Database, actor: string) {
  await authority(db, actor);
  return withNativeFormLoad(db, [formId], async () => {
    const now = await currentTime(db);
    const [directory, station, rows, history, controls, billing, bills, costs] =
      await Promise.all([
        locations(db),
        existing<StationValue>(db, stationKey),
        db
          .prepare(
            "SELECT value FROM marketplace_settings WHERE `key` LIKE 'storage:lot:%'",
          )
          .all<{ value: string }>(),
        db
          .prepare(`SELECT a.command_result_json AS receipt,a.created_at AS at,u.display_name AS actor FROM audit_logs a
  LEFT JOIN users u ON u.id=a.actor_id WHERE a.subject_type='warehouse_inventory' AND a.action='warehouse.inventory'
  ORDER BY a.created_at DESC,a.id DESC LIMIT 100`)
          .all<{ receipt: string; actor: string; at: number }>(),
        Promise.all(
          (
            [
              'warehouseInventory',
              ...prerequisites('warehouseInventory'),
            ] as const
          ).map((key) => readControl(db, key, null, now)),
        ).catch(() => []),
        readControl(db, 'warehouseBilling', null, now).catch(() => null),
        warehouseBills(db, { staff: actor }),
        db
          .prepare(`SELECT subject_id AS lotId,SUM(CAST(json_extract(command_result_json,'$.amountPaisa') AS INTEGER)) AS amount
        FROM audit_logs WHERE subject_type='warehouse_inventory' AND action='warehouse.inventory'
        AND json_extract(command_result_json,'$.action')='fee' GROUP BY subject_id`)
          .all<{ lotId: string; amount: number }>(),
      ]);
    const live =
      controls.length > 0 &&
      controls.every((c) => ['on', 'selected'].includes(c.setting.rule.mode));
    const [
      { checked, ready, pass, progress, stage, due, verification },
      weightsReady,
    ] = await Promise.all([
      stationState(db, directory, station, now),
      packedWeightSchemaAvailable(db),
    ]);
    const eligibleOrders = weightsReady ? await orderSql(db) : null;
    const enabled = (seller: string) =>
      live && ready && controls.every((c) => allowed(c.setting.rule, seller));
    const fee = (sellerId: string) =>
      billing && allowed(billing.setting.rule, sellerId)
        ? billing.setting.rule.storageFeePaisa!
        : 0;
    const allLots = rows.results.map((r) => JSON.parse(r.value) as Lot);
    const lots = allLots.filter(active).sort((a, b) => a.since - b.since);
    const [offers, lines] =
      live && ready
        ? await Promise.all([
            db
              .prepare(
                sourceSql(db) +
                  ' ORDER BY s.trading_name,p.name_en,x.platform_sku',
              )
              .bind(actor)
              .all<Offer>(),
            eligibleOrders === null
              ? { results: [] }
              : db
                  .prepare(
                    eligibleOrders + unassigned + ' ORDER BY o.placed_at',
                  )
                  .bind(actor, actor)
                  .all<OrderLine>(),
          ])
        : [{ results: [] }, { results: [] }];
    // Resolve open handoff holds in one query even while intake is paused.
    const assigned =
      eligibleOrders !== null && lots.some((lot) => lot.order)
        ? (
            await db
              .prepare(
                'SELECT eligible.*,h.source_id AS lotId FROM (' +
                  eligibleOrders +
                  ") eligible JOIN order_fulfillment_holds h ON h.order_item_id=eligible.itemId WHERE h.source_type='warehouse_inventory' AND h.ended_at IS NULL",
              )
              .bind(actor, actor)
              .all<OrderLine & { lotId: string }>()
          ).results
        : [];
    const byLot = new Map(assigned.map((line) => [line.lotId, line]));
    const key = (row: Pick<OrderLine, 'sellerId' | 'offerId' | 'quantity'>) =>
      JSON.stringify([row.sellerId, row.offerId, row.quantity]);
    const matches = new Map<string, OrderLine[]>();
    for (const line of lines.results) {
      if (!enabled(line.sellerId)) continue;
      const entry = key(line);
      const list = matches.get(entry) ?? [];
      list.push(line);
      matches.set(entry, list);
    }
    const current = lots.map((lot) => {
      const assignedLine = byLot.get(lot.lotId);
      const line =
        assignedLine &&
        lot.order &&
        assignedLine.itemId === lot.order.itemId &&
        assignedLine.reservation === lot.order.reservation &&
        quantityMatches(lot, assignedLine)
          ? assignedLine
          : null;
      return {
        ...lot,
        revision: lotRevision(lot, directory.data.revision, station.data),
        actions: actions(lot, enabled(lot.sellerId), line),
        orders: lot.stage === 'stocked' ? (matches.get(key(lot)) ?? []) : [],
      };
    });
    const billByLot = new Map(bills.map((b) => [b.lotId, b]));
    const costByLot = new Map(
      costs.results.map((row) => [row.lotId, Number(row.amount)]),
    );
    const reports = new Map<
      string,
      {
        shop: string;
        sellerId: string;
        received: number;
        held: number;
        returned: number;
        released: number;
        lost: number;
        costs: number;
        billed: number;
        credits: number;
      }
    >();
    for (const lot of allLots) {
      const totals = reports.get(lot.sellerId) ?? {
        shop: lot.shop,
        sellerId: lot.sellerId,
        received: 0,
        held: 0,
        returned: 0,
        released: 0,
        lost: 0,
        costs: 0,
        billed: 0,
        credits: 0,
      };
      totals.received += lot.quantity;
      if (
        lot.stage === 'lost' ||
        lot.stage === 'released' ||
        lot.stage === 'returned'
      )
        totals[lot.stage] += lot.quantity;
      else totals.held += lot.quantity;
      totals.costs += costByLot.get(lot.lotId) ?? 0;
      const bill = billByLot.get(lot.lotId);
      if (bill?.decision === 'warehouse.accept') {
        totals.billed += bill.amountPaisa;
        if (bill.creditedAt !== null) totals.credits += bill.amountPaisa;
      }
      reports.set(lot.sellerId, totals);
    }
    return {
      bills,
      reports: [...reports.values()],
      billingUnavailable: !billing,
      live,
      checked,
      weightsReady,
      sample: sample(now, station.data),
      station: pass,
      progress,
      stage,
      verification,
      due,
      damaged: station.raw !== null && !pass && !progress,
      bins: directory.data.bins,
      offers: offers.results
        .filter((r) => billing && enabled(r.sellerId))
        .map((row) => ({
          ...row,
          feePaisa: fee(row.sellerId),
          expected: productKeys(
            row,
            directory.data.revision,
            station.data,
            fee(row.sellerId),
          ),
        })),
      current,
      history: history.results.map(({ at, actor, receipt }) => ({
        ...(JSON.parse(receipt) as RecordEntry),
        at,
        actor,
      })),
    };
  });
}
export type WarehouseWorkspace = Awaited<ReturnType<typeof inventoryWorkspace>>;

const drillAction = (action: string): action is DrillAction =>
  drillActions.some((key) => key === action);
function command(input: Record<string, unknown>) {
  const { action, requestId, expected, confirmed } = input;
  if (
    typeof action !== 'string' ||
    !['test', 'receive', ...steps, ...drillActions].includes(action) ||
    typeof expected !== 'string' ||
    !expected ||
    expected.length > 128 ||
    confirmed !== true ||
    typeof requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(requestId)
  )
    throw invalid();
  const fields: Record<Action, string[]> = {
    test: ['courierName', 'printerCode'],
    scanPhoto: ['printerCode'],
    scanReader: ['printerCode'],
    handoff: ['courierName'],
    track: [],
    back: [],
    problem: [],
    receive: ['offerId', 'placeId', 'quantity'],
    check: ['lotId'],
    stock: ['lotId', 'placeId'],
    move: ['lotId', 'placeId'],
    pick: ['lotId', 'itemId'],
    pack: ['lotId'],
    release: ['lotId'],
    return: ['lotId'],
    loss: ['lotId'],
    fee: ['lotId', 'amountPaisa'],
  };
  const needsNote = !drillAction(action) || action === 'problem';
  const needsReference = !['scanPhoto', 'scanReader', 'problem'].includes(
    action,
  );
  const reference = needsReference ? input.reference : '';
  const note = needsNote ? input.note : '';
  if (
    typeof reference !== 'string' ||
    (needsReference && !/^[A-Za-z0-9][A-Za-z0-9._/-]{2,46}$/.test(reference))
  )
    throw new InventoryError(
      'Use 3 to 47 letters or digits. You can also use a dot, dash, slash or underscore after the first character.',
      400,
    );
  if (
    typeof note !== 'string' ||
    (needsNote &&
      (note.trim().length < 4 || note.length > 240 || /\p{Cc}/u.test(note)))
  )
    throw new InventoryError('Write 4 to 240 characters on one line.', 400);
  const extra = fields[action as Action];
  const allowed = ['action', 'requestId', 'expected', 'confirmed', ...extra];
  if (needsNote) allowed.push('note');
  if (needsReference) allowed.push('reference');
  if (
    Object.keys(input).some((k) => !allowed.includes(k)) ||
    extra.some((k) => {
      const v = input[k];
      return k === 'amountPaisa' || k === 'quantity'
        ? typeof v !== 'number' ||
            !Number.isSafeInteger(v) ||
            v < 1 ||
            v > 1_000_000_000
        : typeof v !== 'string' || !v.trim() || v.length > 191;
    })
  )
    throw invalid();
  return {
    action: action as Action,
    expected,
    id: 'wh:' + requestId,
    reference,
    note: note.trim(),
  };
}

async function advanceDrill(
  db: D1Database,
  station: StationRecord,
  actor: string,
  now: number,
  action: DrillAction,
  expected: string,
  input: Record<string, unknown>,
  result: RecordEntry,
) {
  const { pass, progress, guard } = await stationCheck(db, station, now);
  const current = progress?.drill;
  const sampleLabel = sample(now, station.data);
  const statements = [...station.guard()];
  const { id, reference } = result;
  const clock = checkoutCommitClock(db);
  const saveStep = (drill: Drill) => {
    result.progress = {
      revision: id,
      at: now,
      drill,
      previous: drill.stage === 'problem' ? null : pass,
    };
  };
  const stale = () =>
    new InventoryError(
      'The check changed or ran out of time. Refresh to see the next step.',
    );
  if (action === 'problem') {
    if (expected !== (progress?.revision ?? sampleLabel.revision))
      throw stale();
    if (current && current.stage !== 'problem') result.reference = current.code;
    saveStep({ stage: 'problem' });
  } else if (action === 'scanPhoto' || action === 'scanReader') {
    if (
      current &&
      current.stage !== 'problem' &&
      now < current.scannedAt + lifetime
    )
      throw stale();
    if (
      expected !== sampleLabel.revision ||
      input.printerCode !== sampleLabel.code
    )
      throw new InventoryError(
        'Print the current test label and scan its code again.',
      );
    statements.push(
      ...offerGuard(db, clock + ' >= ? AND ' + clock + ' < ?', [
        now,
        (nepalDay(now) + 1) * day - nepalOffset,
      ]),
    );
    result.reference = sampleLabel.code;
    saveStep({
      stage: 'scanned',
      id,
      code: sampleLabel.code,
      method: action === 'scanPhoto' ? 'photo' : 'scanner',
      scannedAt: now,
    });
  } else {
    if (
      !progress ||
      expected !== progress.revision ||
      !current ||
      current.stage === 'problem' ||
      now >= current.scannedAt + lifetime
    )
      throw stale();
    const expires = current.scannedAt + lifetime;
    statements.push(
      ...guard(),
      ...offerGuard(db, clock + ' >= ? AND ' + clock + ' < ?', [now, expires]),
    );
    const reserve = async (key: string) => {
      if (
        await db
          .prepare('SELECT 1 FROM marketplace_settings WHERE `key`=?')
          .bind(key)
          .first()
      )
        throw new InventoryError(
          'That number was used for another test. Check the receipt or report a problem.',
        );
      statements.push(save(db, key, true, { id: current.id }, actor, now));
    };
    if (action === 'handoff' && current.stage === 'scanned') {
      const courierName = String(input.courierName).trim().replace(/ +/g, ' ');
      if (
        courierName.length < 2 ||
        courierName.length > 70 ||
        /\p{Cc}/u.test(courierName)
      )
        throw new InventoryError(
          'Enter the courier company name in 2 to 70 characters.',
          400,
        );
      await reserve(drillKey(courierName, reference));
      saveStep({ ...current, stage: 'handed', courierName, reference });
    } else if (action === 'track' && current.stage === 'handed') {
      await reserve(drillKey(current.courierName, reference, 'track:'));
      saveStep({ ...current, stage: 'tracked', tracking: reference });
    } else if (action === 'back' && current.stage === 'tracked') {
      await reserve(drillKey(current.courierName, reference, 'back:'));
      result.station = {
        revision: id,
        at: now,
        expires,
        courierName: current.courierName,
        reference: current.reference,
        scan: {
          id: current.id,
          code: current.code,
          method: current.method,
          scannedAt: current.scannedAt,
          tracking: current.tracking,
          returned: reference,
        },
      };
    } else throw stale();
  }
  statements.push(
    save(
      db,
      stationKey,
      station.raw === null,
      result.progress ?? result.station,
      actor,
      now,
    ),
  );
  return statements;
}

export async function changeInventory(
  db: D1Database,
  actor: string,
  input: Record<string, unknown>,
) {
  const staff = await authority(db, actor);
  const { action, expected, id, reference, note } = command(input);
  const lotId =
    action === 'receive'
      ? hash(reference.toUpperCase()).slice(0, 32)
      : typeof input.lotId === 'string'
        ? input.lotId
        : 'station';
  if (
    action !== 'test' &&
    !drillAction(action) &&
    !/^[a-f0-9]{32}$/.test(lotId)
  )
    throw invalid();
  const now = await currentTime(db),
    clock = checkoutCommitClock(db);
  const source = {
    action: 'warehouse.inventory',
    subjectType: 'warehouse_inventory',
    subjectId: lotId,
  };
  const ctx = {
    actorId: actor,
    now,
    expectedRevision: expected,
    requestId: id,
  };
  const proof = await nativeCommandProvenance(db, source.action, expected);
  async function receipt() {
    try {
      return await commandReceipt(db, ctx, source, input, proof);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('different command content')
      )
        throw new InventoryError(changed);
      throw error;
    }
  }
  const prior = await receipt();
  if (prior.replayed) return prior.result as RecordEntry;
  const statements = [...staff.statements];
  const availability: D1PreparedStatement[] = [];
  const station = await existing<StationValue>(db, stationKey);
  const result: RecordEntry = {
    id,
    action,
    reference,
    note,
    from: null,
    to: null,
    lot: null,
    station: null,
    amountPaisa: null,
  };
  let previous: string | null = null;
  // Old commands may only replay their exact previously saved receipt.
  if (action === 'test')
    throw new InventoryError(
      'Refresh and complete all four steps to renew the check.',
    );
  if (drillAction(action)) {
    previous = station.raw;
    statements.push(
      ...(await advanceDrill(
        db,
        station,
        actor,
        now,
        action,
        expected,
        input,
        result,
      )),
    );
  } else {
    const [directory, snapshot] = await Promise.all([
      locations(db),
      existing<Lot>(db, lotKey(lotId)),
    ]);
    const old = snapshot.data;
    previous = snapshot.raw;
    const target = directory.data.bins.find(
      (b) => b.enabled && b.id === input.placeId,
    );
    if (
      ['receive', 'stock', 'move'].includes(action) &&
      (!target || (action === 'move' && target.id === old?.placeId))
    )
      throw new InventoryError('Choose an open bin for these goods.', 400);
    statements.push(...snapshot.guard());
    let lot: Lot;
    if (action === 'receive') {
      if (old)
        throw new InventoryError(
          'That receipt was already counted. Check its history.',
        );
      const offer = await db
        .prepare(sourceSql(db) + ' AND x.id=?')
        .bind(actor, input.offerId)
        .first<Offer>();
      const quantity = Number(input.quantity);
      const billing = await readControl(
        db,
        'warehouseBilling',
        offer?.sellerId,
        now,
      );
      const feePaisa = billing.enabled
        ? billing.setting.rule.storageFeePaisa!
        : 0;
      if (
        !offer ||
        offer.offerId !== input.offerId ||
        productKeys(offer, directory.data.revision, station.data, feePaisa) !==
          expected ||
        offer.available < quantity ||
        !Number.isSafeInteger(quantity * offer.units)
      )
        throw new InventoryError(changed);
      const { ownerId, sellerId, shop, name, sku, unit, units, offerId } =
        offer;
      lot = {
        lotId,
        ownerId,
        sellerId,
        shop,
        name,
        sku,
        unit,
        units,
        offerId,
        receipt: reference,
        quantity,
        order: null,
        stage: 'received',
        placeId: target!.id,
        revision: id,
        since: now,
      };
      availability.push(...billing.guards());
      if (feePaisa)
        statements.push(await quoteWarehouseFee(db, actor, lot, feePaisa));
      // Goods leave the shop's sellable count exactly once. Neither return nor
      // release credits stock: only the owner can confirm a fresh physical count.
      statements.push(
        ...offerGuard(
          db,
          `EXISTS(${sourceSql(db)} AND x.id=? AND s.id=? AND s.user_id=? AND k.revision=? AND k.available=? AND x.units_per_offer=? AND x.base_unit=? AND HEX(x.platform_sku)=HEX(?) AND HEX(p.name_en)=HEX(?) AND HEX(s.trading_name)=HEX(?))`,
          [
            actor,
            offerId,
            sellerId,
            ownerId,
            offer.revision,
            offer.available,
            units,
            unit,
            sku,
            name,
            shop,
          ],
        ),
        db
          .prepare(`UPDATE offer_stock SET available=available-?,revision=revision+1,updated_at=${clock}
     WHERE offer_id=? AND revision=? AND available>=?`)
          .bind(quantity, offerId, offer.revision, quantity),
        ...offerGuard(db, 'changes()=1', []),
        db
          .prepare(`INSERT INTO offer_stock_events(id,offer_id,kind,available_delta,reserved_delta,reason,actor_id,request_id,created_at)
     VALUES(?,?,'warehouse_receive',?,0,?,?,?,${clock})`)
          .bind(
            id,
            offerId,
            -quantity,
            'Moved to warehouse, receipt ' + reference,
            actor,
            id,
          ),
      );
    } else {
      if (
        !old ||
        !active(old) ||
        lotRevision(old, directory.data.revision, station.data) !== expected ||
        old.lotId !== lotId ||
        old.ownerId === actor
      )
        throw new InventoryError(changed);
      const own = old.order;
      // A settings snapshot cannot override the last recorded handover or
      // move a lot to a different owner. This includes recovery while paused.
      const lotProof = `SELECT a.next_json AS receipt FROM audit_logs a
        JOIN seller_profiles s ON s.id=? AND s.user_id=?
        WHERE a.id=? AND a.action='warehouse.inventory.saved' AND a.subject_type='warehouse_inventory' AND a.subject_id=?
        AND NOT EXISTS(SELECT 1 FROM audit_logs newer WHERE newer.subject_type=a.subject_type AND newer.subject_id=a.subject_id
          AND newer.action=a.action AND (newer.created_at>a.created_at OR HEX(newer.previous_json)=HEX(?)))
        AND NOT EXISTS(SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.id=? AND o.customer_id=?)`;
      const lotValues = [
        old.sellerId,
        old.ownerId,
        old.revision,
        lotId,
        snapshot.raw,
        own?.itemId ?? null,
        actor,
      ];
      const recorded = await db
        .prepare(lotProof)
        .bind(...lotValues)
        .first<{ receipt: string }>();
      if (
        !recorded ||
        JSON.stringify((JSON.parse(recorded.receipt) as RecordEntry).lot) !==
          snapshot.raw
      )
        throw new InventoryError(
          'The shop or stock record does not match the last receipt. Ask another Super Admin to check the history.',
        );
      statements.push(
        ...offerGuard(db, `EXISTS(${lotProof} AND HEX(a.next_json)=HEX(?))`, [
          ...lotValues,
          recorded.receipt,
        ]),
      );
      const orderAction = ['pick', 'pack', 'release'].includes(action);
      if (orderAction && !(await packedWeightSchemaAvailable(db)))
        throw new InventoryError(
          'A site manager must set up parcel weights before this order can leave the warehouse.',
        );
      const select =
        (orderAction ? await orderSql(db) : '') +
        (own ? ownHold : unassigned) +
        ' AND i.id=? AND v.offer_id=? AND s.id=? AND s.user_id=? AND i.quantity=? AND x.units_per_offer=? AND x.base_unit=?';
      const params = [
        actor,
        actor,
        ...(own ? [lotId] : []),
        own?.itemId ?? input.itemId ?? '',
        old.offerId,
        old.sellerId,
        old.ownerId,
        old.quantity,
        old.units,
        old.unit,
      ];
      const line = orderAction
        ? await db
            .prepare(select)
            .bind(...params)
            .first<OrderLine>()
        : null;
      if (!actions(old, true, line).includes(action))
        throw new InventoryError(changed);
      if (orderAction) {
        if (
          !line ||
          !quantityMatches(old, line) ||
          (own
            ? own.reservation !== line.reservation
            : line.itemId !== input.itemId)
        )
          throw new InventoryError(changed);
        // Serialize picks even when two bins are assigned to one line at once.
        statements.push(
          db
            .prepare('UPDATE order_items SET quantity=quantity WHERE id=?')
            .bind(line.itemId),
          ...offerGuard(
            db,
            `EXISTS(${select} AND v.id=? AND i.fulfillment_status=?)`,
            [...params, line.reservation, line.stage],
          ),
        );
      }
      lot = { ...old, revision: id };
      if (action === 'pick') {
        lot.order = line;
        lot.stage = 'picked';
        statements.push(
          db
            .prepare(`INSERT INTO order_fulfillment_holds
     (id,order_item_id,reason,source_type,source_id,imposed_by,owner_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
     VALUES(?,?,'carrier','warehouse_inventory',?,?,?,0,1,${clock},${clock}+86400000)`)
            .bind(id, line!.itemId, lotId, actor, actor),
        );
      }
      if (action === 'check') lot.stage = 'checked';
      if (action === 'stock') lot.stage = 'stocked';
      if (action === 'move' || action === 'stock') lot.placeId = target!.id;
      if (action === 'pack') lot.stage = 'packed';
      if (action === 'fee') result.amountPaisa = Number(input.amountPaisa);
      if (action === 'return' || action === 'release' || action === 'loss') {
        lot.stage =
          action === 'return'
            ? 'returned'
            : action === 'release'
              ? 'released'
              : 'lost';
        // Lost goods assigned to an order stay on hold until the owner takes
        // responsibility for the replacement. Losing a lot never permits dispatch.
        if (!own || action !== 'loss') lot.placeId = null;
        if (own && action !== 'loss') {
          statements.push(
            db
              .prepare(`UPDATE order_fulfillment_holds SET ended_at=${clock},ended_by=?,release_reason=?,revision=revision+1
      WHERE source_type='warehouse_inventory' AND source_id=? AND order_item_id=? AND ended_at IS NULL`)
              .bind(
                actor,
                action === 'release'
                  ? 'Packed goods released.'
                  : 'Returned to owner for fulfilment.',
                lotId,
                own.itemId,
              ),
            ...offerGuard(db, 'changes()=1', []),
          );
        }
      }
    }
    if (!['return', 'release', 'loss', 'fee'].includes(action)) {
      const access = await readControl(
        db,
        'warehouseInventory',
        lot.sellerId,
        now,
      );
      if (!access.enabled)
        throw new InventoryError('Stock work is paused for this shop.', 403);
      const readiness = await stationState(db, directory, station, now);
      if (!readiness.ready)
        throw new InventoryError(
          'Check the printer, courier and open bins before taking in or moving stock.',
        );
      // A scheduled pause or expired equipment check must also stop an
      // intake that was already in progress when the deadline arrived.
      availability.push(...readiness.guards(), ...access.guards());
    } else statements.unshift(...directory.guard());
    const binName = (key?: string | null) => {
      const b = directory.data.bins.find((b) => b.id === key);
      return b ? place(b) : null;
    };
    result.from = binName(old?.placeId);
    result.to = binName(lot.placeId);
    result.lot = lot;
    if (old) {
      statements.push(
        db
          .prepare(
            'UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=? AND HEX(value)=HEX(?)',
          )
          .bind(JSON.stringify(lot), actor, now, lotKey(lotId), snapshot.raw),
        ...offerGuard(db, 'changes()=1', []),
      );
    } else {
      statements.push(save(db, lotKey(lotId), true, lot, actor, now));
    }
  }
  statements.push(
    db
      .prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,previous_json,next_json,request_id,created_at)
 VALUES(?,?,'warehouse.inventory.saved','warehouse_inventory',?,?,?,?,?)`)
      .bind(id, actor, lotId, previous, JSON.stringify(result), id, now),
  );
  try {
    await db.batch([...statements, prior.insert(result), ...availability]);
  } catch (error) {
    const retry = await receipt();
    if (retry.replayed) return retry.result as RecordEntry;
    if (/constraint|guard|held|immutable|duplicate/i.test(String(error)))
      throw new InventoryError(changed);
    throw error;
  }
  return result;
}
