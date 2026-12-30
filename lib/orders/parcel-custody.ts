import { noCombinedApproval } from './combined-shipping-lock';
import { createHash } from 'node:crypto';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { allowed } from '../control-centre/features';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import {
  nativeCommandProvenance,
  withNativeFormLoad,
} from '../operations/native-form-health';
import { independentOrderItemSql } from '../payments/company-owned';
import { offerGuard } from '../products/offer-support';
import { commandReceipt } from '../workflows/contracts';
import { releasedSellerOrder } from './packing-slip';

const locationKey = 'storage:parcel-bins';
const formId = 'staff.parcel-custody';
const changed =
  'The parcel, location or permission changed. Refresh and check again.';
export class CustodyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 = 409,
  ) {
    super(message);
  }
}
class Restricted extends CustodyError {
  constructor() {
    super('Only Super Admin can manage parcel storage.', 403);
  }
}
export type Bin = { id: string; site: string; bin: string; enabled: boolean };
type Directory = { revision: string | null; bins: Bin[] };
type Stored = {
  jobId: string;
  orderId: string;
  sellerId: string;
  orderNumber: string;
  shop: string;
  receipt: string;
  placeId: string;
  since: number;
  items: number;
};
type Candidate = {
  jobId: string;
  orderId: string;
  sellerId: string;
  orderNumber: string;
  shop: string;
  version: number;
  storageHistory: number;
  items: number;
  ownerId: string;
  buyerId: string | null;
};
type History = {
  id: string;
  action: 'location' | 'receive' | 'move' | 'release';
  place: string;
  from: string | null;
  orderNumber: string | null;
  shop: string | null;
  items: number;
  reference: string;
};
export const place = (bin: Bin) => bin.site + ' · ' + bin.bin;
const invalid = () =>
  new CustodyError('Check the parcel, bin and receipt details.', 400);
const checksum = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
const nowAt = async (db: D1Database) =>
  Number(
    (await db
      .prepare('SELECT ' + checkoutCommitClock(db) + ' AS now')
      .first<{ now: number }>())!.now,
  );
const authority = (db: D1Database, actor: string) =>
  staffMutationGuard(db, actor, 'order.manage', Restricted, 'super_admin');
const roleGuard = (db: D1Database, jobId: string, actor: string) =>
  offerGuard(
    db,
    `EXISTS(SELECT 1 FROM shipping_jobs j JOIN seller_profiles s ON s.id=j.seller_id
  JOIN orders o ON o.id=j.order_id WHERE j.id=? AND s.user_id<>? AND (o.customer_id IS NULL OR o.customer_id<>?))`,
    [jobId, actor, actor],
  );

export async function locations(db: D1Database) {
  const row = await db
    .prepare('SELECT value FROM marketplace_settings WHERE `key`=?')
    .bind(locationKey)
    .first<{ value: string }>();
  const data: Directory = row
    ? JSON.parse(row.value)
    : { revision: null, bins: [] };
  const guard = () =>
    row
      ? offerGuard(
          db,
          'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
          [locationKey, row.value],
        )
      : offerGuard(
          db,
          'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)',
          [locationKey],
        );
  const openBins = data.bins.filter(
    (b) => b.enabled === true && b.id && b.site && b.bin,
  ).length;
  return { data, guard, raw: row?.value, openBins };
}

// The open handoff holds are the current custody record. All items in the
// parcel point at the same immutable operation receipt. No inventory is copied.
export const activeSql = `SELECT DISTINCT e.id AS receipt,e.shipping_job_id AS jobId,e.order_id AS orderId,
  j.seller_id AS sellerId,e.payload_json AS payload FROM order_fulfillment_holds held
  JOIN parcel_operation_events e ON e.id=held.source_id
  JOIN shipping_jobs j ON j.id=e.shipping_job_id AND j.order_id=e.order_id
  WHERE held.source_type='warehouse_custody' AND held.ended_at IS NULL`;
export async function stored(db: D1Database, jobId?: string) {
  const active = await db
    .prepare(activeSql + (jobId ? ' AND e.shipping_job_id=?' : ''))
    .bind(...(jobId ? [jobId] : []))
    .all<{
      receipt: string;
      jobId: string;
      orderId: string;
      sellerId: string;
      payload: string;
    }>();
  return active.results.map(({ payload, ...row }): Stored => {
    const { orderNumber, shop, since, placeId, items } = JSON.parse(payload);
    return { ...row, orderNumber, shop, since, placeId, items };
  });
}

// NCM can have a booking in progress before tracking or a courier is attached.
// Old D1 installations may have no booking table. If the probe fails, no intake.
export async function hasCourierBookingsTable(db: D1Database) {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  return !!(await db
    .prepare(
      maria
        ? "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ncm_bookings'"
        : "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ncm_bookings'",
    )
    .first());
}

export async function intakeQuery(db: D1Database) {
  const ncm = await hasCourierBookingsTable(db);
  const now = checkoutCommitClock(db);
  const lines =
    "i.order_id=o.id AND i.seller_id=j.seller_id AND i.fulfillment_status<>'cancelled'";
  const count = `(SELECT COUNT(*) FROM order_items i WHERE ${lines})`;
  // Receiving and releasing leaves the shipping version untouched. Include
  // retained custody holds so an earlier check-in screen cannot reopen it.
  const history = `(SELECT COUNT(*) FROM order_items i JOIN order_fulfillment_holds old_hold ON old_hold.order_item_id=i.id
    WHERE i.order_id=o.id AND i.seller_id=j.seller_id AND old_hold.source_type='warehouse_custody')`;
  const sql = `SELECT j.id AS jobId,o.id AS orderId,o.order_number AS orderNumber,j.seller_id AS sellerId,
      s.trading_name AS shop,s.user_id AS ownerId,o.customer_id AS buyerId,sp.version,${count} AS items,${history} AS storageHistory
    FROM shipping_jobs j JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
    JOIN orders o ON o.id=j.order_id JOIN seller_profiles s ON s.id=j.seller_id JOIN users u ON u.id=s.user_id
    JOIN order_response_portions p ON p.order_id=o.id AND p.seller_id=s.id AND p.operator_mode='seller'
    WHERE j.direction='outbound' AND j.status='pickup_requested' AND j.tracking_code IS NULL
      AND j.pickup_window_start IS NULL AND j.pickup_window_end IS NULL AND sp.method IS NULL
      AND sp.rider_user_id IS NULL AND sp.collected_paisa=0
      AND NOT EXISTS(SELECT 1 FROM shipping_jobs other WHERE other.order_id=o.id AND other.seller_id=s.id
        AND other.direction='outbound' AND other.id<>j.id)
      AND NOT EXISTS(SELECT 1 FROM delivery_assignments d WHERE d.order_id=o.id)
      ${ncm ? 'AND NOT EXISTS(SELECT 1 FROM ncm_bookings booking WHERE booking.job_id=j.id)' : ''}
      AND ${releasedSellerOrder(now)} AND ${count}>0
      AND NOT EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_response_items r ON r.order_item_id=i.id
        WHERE ${lines} AND (i.fulfillment_status<>'ready_for_pickup' OR NOT (${independentOrderItemSql('i')})
          OR r.portion_id IS NULL OR r.portion_id<>p.id OR r.released_at>${now}
          OR EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.ended_at IS NULL
            AND h.source_type<>'warehouse_custody')))`;
  return { sql, count, history };
}

const eligibleFor = (row: Candidate, actor: string) =>
  row.ownerId !== actor && row.buyerId !== actor;
const revision = (
  row: Candidate,
  receipt: string | null,
  directory: string | null,
) =>
  checksum([
    directory,
    row.jobId,
    row.orderId,
    row.sellerId,
    row.version,
    row.storageHistory,
    row.items,
    receipt,
  ]);
const openHold = `SELECT 1 FROM order_fulfillment_holds h JOIN order_items i ON i.id=h.order_item_id
  WHERE i.order_id=? AND i.seller_id=? AND h.source_type='warehouse_custody' AND h.ended_at IS NULL`;

export async function custodyWorkspace(db: D1Database, actor: string) {
  await authority(db, actor);
  return withNativeFormLoad(db, [formId], async () => {
    const now = await nowAt(db);
    const [directory, current, settings, history] = await Promise.all([
      locations(db),
      stored(db),
      readControl(db, 'warehouseCustody', null, now).catch(() => null),
      db
        .prepare(`SELECT a.command_result_json AS receipt,a.created_at AS at,u.display_name AS actor
        FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
        WHERE a.subject_type='parcel_storage' AND a.command_result_json IS NOT NULL
        ORDER BY a.created_at DESC,a.id DESC LIMIT 80`)
        .all<{ receipt: string; actor: string; at: number }>(),
    ]);
    const active =
      !!settings && ['on', 'selected'].includes(settings.setting.rule.mode);
    let candidates: Candidate[] = [];
    let unavailable = false;
    if (active)
      try {
        const { sql } = await intakeQuery(db);
        candidates = (
          await db.prepare(sql + ' ORDER BY o.placed_at,j.id').all<Candidate>()
        ).results.filter(
          (row) =>
            eligibleFor(row, actor) &&
            allowed(settings!.setting.rule, row.sellerId),
        );
      } catch {
        unavailable = true;
      }
    const byJob = new Map(current.map((row) => [row.jobId, row]));
    const move = new Map(candidates.map((row) => [row.jobId, row]));
    return {
      ...directory.data,
      active,
      unavailable,
      now,
      ready: candidates
        .filter((row) => !byJob.has(row.jobId))
        .map((row) => ({
          jobId: row.jobId,
          shop: row.shop,
          orderNumber: row.orderNumber,
          items: row.items,
          revision: revision(row, null, directory.data.revision),
        })),
      current: current.map(
        ({ jobId, shop, orderNumber, items, placeId, since, receipt }) => {
          const row = move.get(jobId);
          return {
            jobId,
            shop,
            orderNumber,
            items,
            placeId,
            since,
            receipt,
            revision: row
              ? revision(row, receipt, directory.data.revision)
              : null,
          };
        },
      ),
      history: history.results.map((row) => ({
        ...(JSON.parse(row.receipt) as History),
        at: row.at,
        actor: row.actor,
      })),
    };
  });
}
export type CustodyWorkspace = Awaited<ReturnType<typeof custodyWorkspace>>;

function clean(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 60 ||
    /[\p{Cc}\p{Bidi_Control}<>]/u.test(value)
  )
    throw invalid();
  return value.trim().replace(/\s+/gu, ' ');
}

export async function changeCustody(
  db: D1Database,
  actor: string,
  input: Record<string, unknown>,
): Promise<History> {
  const staff = await authority(db, actor);
  const { action, requestId, jobId, placeId, receipt, expected, confirmed } =
    input;
  if (
    confirmed !== true ||
    typeof requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(requestId) ||
    (action !== 'location' &&
      action !== 'receive' &&
      action !== 'move' &&
      action !== 'release')
  )
    throw invalid();
  const fields = [
    'action',
    'requestId',
    'expected',
    'confirmed',
    ...(action === 'location'
      ? ['site', 'bin', 'placeId', 'enabled']
      : action === 'release'
        ? ['jobId', 'receipt', 'reference']
        : ['jobId', 'receipt', 'placeId', 'reference']),
  ];
  if (Object.keys(input).some((key) => !fields.includes(key))) throw invalid();
  if (
    expected !== null &&
    (typeof expected !== 'string' || !expected || expected.length > 128)
  )
    throw invalid();
  const now = await nowAt(db);
  const source = {
    action: 'storage.' + action,
    subjectType: 'parcel_storage',
    subjectId: action === 'location' ? 'locations' : String(jobId),
  };
  const context = {
    actorId: actor,
    now,
    expectedRevision: expected,
    requestId: 'storage:' + requestId,
  };
  const proof = await nativeCommandProvenance(db, source.action, expected);
  const getReceipt = async () => {
    try {
      return await commandReceipt(db, context, source, input, proof);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('different command content')
      )
        throw new CustodyError(changed);
      throw error;
    }
  };
  const prior = await getReceipt();
  if (prior.replayed) return prior.result as History;
  const id = context.requestId;
  const statements = [...staff.statements];
  const availability: D1PreparedStatement[] = [];
  let result: History;
  if (action === 'location') {
    const directory = await locations(db);
    if (directory.data.revision !== expected) throw new CustodyError(changed);
    const old = directory.data.bins.find((bin) => bin.id === placeId);
    if (placeId !== null && !old) throw invalid();
    if (typeof input.enabled !== 'boolean' || (!old && !input.enabled))
      throw invalid();
    const entry = {
      id: old?.id ?? crypto.randomUUID(),
      site: clean(input.site),
      bin: clean(input.bin),
      enabled: input.enabled,
    };
    if (
      directory.data.bins.some(
        (bin) =>
          bin.id !== entry.id &&
          bin.site.toLowerCase() === entry.site.toLowerCase() &&
          bin.bin.toLowerCase() === entry.bin.toLowerCase(),
      )
    )
      throw new CustodyError(
        'This site already has that bin. Choose a different name.',
        400,
      );
    if (old && place(old) === place(entry) && old.enabled === entry.enabled)
      throw new CustodyError('Change the name or availability first.', 400);
    const bins = old
      ? directory.data.bins.map((bin) => (bin.id === old.id ? entry : bin))
      : [...directory.data.bins, entry];
    const raw = JSON.stringify({ revision: id, bins });
    if (new TextEncoder().encode(raw).byteLength > 60000)
      throw new CustodyError('This list is full. Reuse an empty bin.', 400);
    statements.push(...directory.guard());
    if (old) {
      const field =
        (db as D1Database & { dialect?: string }).dialect === 'mariadb'
          ? "JSON_VALUE(payload,'$.placeId')"
          : "json_extract(payload,'$.placeId')";
      if ((await stored(db)).some((row) => row.placeId === old.id))
        throw new CustodyError(
          'Move or release the parcels in this bin first.',
        );
      const stockHere =
        "SELECT 1 FROM marketplace_settings WHERE `key` LIKE 'storage:lot:%' AND " +
        field.replace('payload', 'value') +
        '=?';
      if (await db.prepare(stockHere).bind(old.id).first())
        throw new CustodyError('Move or return the stock in this bin first.');
      statements.push(
        ...offerGuard(db, `NOT EXISTS(${stockHere})`, [old.id]),
        ...offerGuard(
          db,
          `NOT EXISTS(SELECT 1 FROM (${activeSql}) occupied WHERE ${field}=?)`,
          [old.id],
        ),
      );
    }
    statements.push(
      (directory.raw
        ? db.prepare(
            'UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=?',
          )
        : db.prepare(
            'INSERT INTO marketplace_settings(value,updated_by,updated_at,`key`) VALUES(?,?,?,?)',
          )
      ).bind(raw, actor, now, locationKey),
    );
    result = {
      id,
      action,
      place: place(entry),
      from: old ? place(old) : null,
      shop: null,
      orderNumber: null,
      items: 0,
      reference: entry.enabled ? 'Open' : 'Closed',
    };
    statements.push(
      db
        .prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,previous_json,next_json,request_id,created_at)
      VALUES(?,?,'storage.bin.saved','parcel_storage',?,?,?,?,?)`)
        .bind(
          id,
          actor,
          entry.id,
          old ? JSON.stringify(old) : null,
          JSON.stringify(entry),
          id,
          now,
        ),
    );
  } else {
    if (
      typeof jobId !== 'string' ||
      !jobId ||
      jobId.length > 191 ||
      typeof input.reference !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{2,46}$/.test(input.reference)
    )
      throw new CustodyError(
        'Use the receipt number. Use only letters, numbers, dots, slashes or dashes.',
        400,
      );
    const priorStorage = (await stored(db, jobId))[0];
    if (
      (priorStorage?.receipt ?? null) !== receipt ||
      (action === 'receive') === !!priorStorage
    )
      throw new CustodyError(changed);
    const clock = checkoutCommitClock(db);
    // Serialize against native booking, assignments and other location changes.
    statements.push(
      db
        .prepare('UPDATE shipping_jobs SET updated_at=updated_at WHERE id=?')
        .bind(jobId),
    );
    const directory = await locations(db);
    const old = directory.data.bins.find(
      (bin) => bin.id === priorStorage?.placeId,
    );
    const bin = directory.data.bins.find(
      (bin) => bin.id === placeId && bin.enabled,
    );
    let parcel: Stored | Candidate;
    if (action === 'release') {
      // Release remains possible after a shutdown, cancellation or another hold.
      // Close only the exact custody holds for the reviewed receipt.
      if (!priorStorage || expected !== priorStorage.receipt)
        throw new CustodyError(changed);
      parcel = priorStorage;
    } else {
      if (!bin || bin.id === old?.id)
        throw new CustodyError('Choose another open bin.', 400);
      const query = await intakeQuery(db);
      const row = await db
        .prepare(query.sql + ' AND j.id=?')
        .bind(jobId)
        .first<Candidate>();
      if (
        !row ||
        row.jobId !== jobId ||
        !eligibleFor(row, actor) ||
        revision(
          row,
          priorStorage?.receipt ?? null,
          directory.data.revision,
        ) !== expected
      )
        throw new CustodyError(changed);
      const access = await readControl(
        db,
        'warehouseCustody',
        row.sellerId,
        now,
      );
      if (!access.enabled)
        throw new CustodyError(
          'New storage and moves are paused for this shop.',
          403,
        );
      parcel = row;
      // Check the rule at the end, after writing the hold and its receipt.
      availability.push(...access.guards());
      statements.push(
        ...directory.guard(),
        ...roleGuard(db, jobId, actor),
        ...offerGuard(
          db,
          `EXISTS(${query.sql} AND j.id=? AND j.order_id=? AND j.seller_id=? AND sp.version=? AND ${query.count}=? AND ${query.history}=?)`,
          [
            jobId,
            row.orderId,
            row.sellerId,
            row.version,
            row.items,
            row.storageHistory,
          ],
        ),
      );
    }
    if (priorStorage) {
      if (
        !(await db
          .prepare('SELECT 1 WHERE ' + noCombinedApproval)
          .bind(parcel.orderId)
          .first())
      )
        throw new CustodyError(
          'Cancel the approved plan in Combined shipping before moving or releasing either parcel.',
        );
      statements.push(
        ...offerGuard(db, noCombinedApproval, [parcel.orderId]),
        ...offerGuard(db, `EXISTS(${openHold} AND h.source_id=?)`, [
          parcel.orderId,
          parcel.sellerId,
          priorStorage.receipt,
        ]),
        db
          .prepare(`UPDATE order_fulfillment_holds SET ended_at=${clock},ended_by=?,release_reason=?,revision=revision+1
          WHERE source_type='warehouse_custody' AND source_id=? AND ended_at IS NULL`)
          .bind(
            actor,
            action === 'move'
              ? 'Moved to another storage bin.'
              : 'Released from parcel storage.',
            priorStorage.receipt,
          ),
      );
    }
    statements.push(
      ...offerGuard(db, `NOT EXISTS(${openHold})`, [
        parcel.orderId,
        parcel.sellerId,
      ]),
    );
    if (action !== 'release') {
      const holdId =
        (db as D1Database & { dialect?: string }).dialect === 'mariadb'
          ? "CONCAT(?,':',i.id)"
          : "?||':'||i.id";
      statements.push(
        db
          .prepare(`INSERT INTO order_fulfillment_holds
        (id,order_item_id,reason,source_type,source_id,imposed_by,owner_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
        SELECT ${holdId},i.id,'carrier','warehouse_custody',?,?,?,0,1,${clock},${clock}+86400000
        FROM order_items i WHERE i.order_id=? AND i.seller_id=? AND i.fulfillment_status='ready_for_pickup'`)
          .bind(id, id, actor, actor, parcel.orderId, parcel.sellerId),
      );
    }
    result = {
      id,
      action,
      orderNumber: parcel.orderNumber,
      shop: parcel.shop,
      items: parcel.items,
      place:
        action === 'release' ? (old ? place(old) : 'Storage') : place(bin!),
      from: old ? place(old) : null,
      reference: input.reference,
    };
    const payload = {
      ...result,
      since: priorStorage?.since ?? now,
      placeId: action === 'release' ? old?.id : bin!.id,
      previous: priorStorage?.receipt ?? null,
    };
    statements.push(
      db
        .prepare(`INSERT INTO parcel_operation_events(id,order_id,shipping_job_id,actor_id,action,payload_json,note,created_at)
      VALUES(?,?,?,?,?,?,?,?)`)
        .bind(
          id,
          parcel.orderId,
          jobId,
          actor,
          'storage_' + action,
          JSON.stringify(payload),
          'Parcel storage receipt.',
          now,
        ),
    );
  }
  try {
    await db.batch([...statements, prior.insert(result), ...availability]);
  } catch (error) {
    const concurrent = await getReceipt();
    if (concurrent.replayed) return concurrent.result as History;
    if (/constraint|guard|held|immutable/i.test(String(error)))
      throw new CustodyError(changed);
    throw error;
  }
  return result;
}
