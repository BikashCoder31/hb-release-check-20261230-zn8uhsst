import { createHash } from 'node:crypto';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { buildCode39Barcode, buildQrSymbol } from '../documents/machine-codes';
import {
  nativeCommandProvenance,
  withNativeFormLoad,
} from '../operations/native-form-health';
import { commandReceipt } from '../workflows/contracts';
import { offerGuard } from '../products/offer-support';
import { packedWeightSchemaAvailable } from '../shipping/packed-weight-storage';
import {
  readPackingParcels,
  type PackingSeller,
  type PackingSlip,
} from './packing-slip';

type Parcel = NonNullable<
  Awaited<ReturnType<typeof readPackingParcels>>['parcels'][number]
>;
type Label = {
  code: string;
  qr: ReturnType<typeof buildQrSymbol>;
  barcode: ReturnType<typeof buildCode39Barcode>;
};
type PaperRow = {
  orderId: string;
  slip: PackingSlip;
  stage: Parcel['stage'];
  label: Label | null;
};
export type ParcelPreview = {
  kind: 'preview';
  revision: string;
  rows: (PaperRow | null)[];
  started?: number;
};
export type ParcelScan = {
  kind: 'scan';
  orderId: string;
  code: string;
  revision: string;
  slip: PackingSlip;
  stage: Parcel['stage'];
  checked: boolean;
  handover: { grams: number; recorded: boolean } | null;
};
export class ParcelToolError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409,
  ) {
    super(message);
  }
}
const invalid = () =>
  new ParcelToolError('Check your parcel choice and try again.', 400);
const stale = () =>
  new ParcelToolError(
    'The parcel or its settings changed. Check it again before continuing.',
    409,
  );
const missing = () =>
  new ParcelToolError(
    'No matching parcel is open for this shop. Check the code or open Orders.',
    404,
  );
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The label has no order number, customer, price, contents or link. A change in
// what goes into the box cancels old labels. Progress to the next step does not.
// The code is an index only. Every lookup also requires current seller authority.
function parcelCode(parcel: Parcel, seller: PackingSeller) {
  // Paper settings must never invalidate a label that is already on a box.
  const { orderNumber, lines, instructions } = parcel.slip;
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bytes = createHash('sha256')
    .update(
      JSON.stringify([
        'packing-label-v1',
        seller.userId,
        seller.sellerId,
        parcel.orderId,
        parcel.itemIds,
        parcel.choice,
        { orderNumber, lines, instructions },
      ]),
    )
    .digest();
  return Array.from(bytes.subarray(0, 16), (byte) => alphabet[byte & 31]).join(
    '',
  );
}
const labelKey = (code: string) => 'shop-label:' + code;
const clockQuery = (db: D1Database) =>
  'SELECT ' + checkoutCommitClock(db) + ' AS now';
const readTime = async (db: D1Database) =>
  Number((await db.prepare(clockQuery(db)).first<{ now: number }>())!.now);

export async function parcelToolsAccess(
  db: D1Database,
  sellerId: string,
  now?: number,
) {
  const at = now ?? (await readTime(db));
  const [codes, bulk, prepare] = await Promise.all([
    readControl(db, 'parcelCodes', sellerId, at),
    readControl(db, 'bulkPacking', sellerId, at),
    readControl(db, 'bulkPreparation', sellerId, at),
  ]);
  return {
    codes: codes.enabled,
    prepareMax: prepare.enabled ? prepare.setting.rule.preparationLimit! : 0,
    max: bulk.enabled ? (bulk.setting.rule.batchLimit ?? 10) : 1,
  };
}

function exactFields(body: Record<string, unknown>, fields: string[]) {
  if (
    Object.keys(body).some((key) => key !== 'action' && !fields.includes(key))
  )
    throw invalid();
}

function event(
  db: D1Database,
  seller: PackingSeller,
  orderId: string,
  id: string,
  action: 'shop_label' | 'shop_check' | 'shop_handover',
  payload: Record<string, unknown>,
  note: string,
  jobId: string | null = null,
) {
  // The native operation journal has a unique ID, so even concurrent retries
  // leave one record. These events never trigger a courier or order transition.
  return db
    .prepare(
      `INSERT ${action === 'shop_label' ? 'OR IGNORE ' : ''}INTO parcel_operation_events
    (id,order_id,shipping_job_id,actor_id,action,payload_json,note,created_at)
    VALUES(?,?,?,?,?,?,?,${checkoutCommitClock(db)})`,
    )
    .bind(
      id,
      orderId,
      jobId,
      seller.userId,
      action,
      JSON.stringify({ sellerId: seller.sellerId, ...payload }),
      note,
    );
}

// Local evidence, journal entry and form history either all commit or none
// do. A retry rechecks authority and current state even for an existing receipt.
async function saveEvidence(
  db: D1Database,
  seller: PackingSeller,
  parcel: Parcel,
  guards: D1PreparedStatement[],
  requestId: string,
  record: D1PreparedStatement,
  handover: boolean,
  revision: string,
  now: number,
) {
  const source = {
    action: handover ? 'seller.parcel.handover' : 'seller.parcel.checked',
    subjectType: 'shop_parcel',
    subjectId: parcel.orderId,
  };
  const context = {
    actorId: seller.userId,
    requestId,
    expectedRevision: revision,
    now,
  };
  const proof = await nativeCommandProvenance(
    db,
    source.action,
    revision,
    'seller',
  );
  const saved = async () => {
    try {
      return await commandReceipt(
        db,
        context,
        source,
        { confirmed: true },
        proof,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('different command content')
      )
        throw stale();
      throw error;
    }
  };
  const previous = await saved();
  if (!previous.replayed) {
    try {
      await commit(db, [record, previous.insert({ id: requestId }), ...guards]);
      return;
    } catch (error) {
      if (error instanceof ParcelToolError || !(await saved()).replayed)
        throw error;
    }
  }
  await commit(db, [
    ...guards,
    ...offerGuard(
      db,
      `EXISTS(SELECT 1 FROM parcel_operation_events
    WHERE id=? AND action=? AND order_id=? AND actor_id=?)`,
      [
        requestId,
        handover ? 'shop_handover' : 'shop_check',
        parcel.orderId,
        seller.userId,
      ],
    ),
  ]);
}

async function commit(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (
      error instanceof Error &&
      /operation_transaction_guards|CHECK constraint failed: valid/i.test(
        error.message,
      )
    )
      throw stale();
    throw error;
  }
}

async function papers(
  db: D1Database,
  seller: PackingSeller,
  body: Record<string, unknown>,
): Promise<ParcelPreview> {
  const printing = body.action === 'print';
  const starting = body.action === 'prepare';
  const preparing = body.paper === 'start';
  if ((starting && !preparing) || (printing && preparing)) throw invalid();
  exactFields(
    body,
    printing || starting
      ? ['orderIds', 'paper', 'revision']
      : ['orderIds', 'paper'],
  );
  const ids = body.orderIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 20 ||
    new Set(ids).size !== ids.length ||
    ids.some(
      (id) =>
        typeof id !== 'string' ||
        !id.trim() ||
        id.length > 191 ||
        /[\p{Cc}]/u.test(id),
    ) ||
    (!preparing && body.paper !== 'label' && body.paper !== 'slip')
  )
    throw invalid();
  const labels = body.paper === 'label';
  // A single packing slip already has its own endpoint. Do not let an old
  // multi-print route continue when the bulk switch has been turned off.
  const batch = await readPackingParcels(db, ids, seller);
  const policies = await Promise.all([
    ...(preparing
      ? [readControl(db, 'bulkPreparation', seller.sellerId, batch.now)]
      : []),
    ...(!preparing && (!labels || ids.length > 1)
      ? [readControl(db, 'bulkPacking', seller.sellerId, batch.now)]
      : []),
    ...(labels
      ? [readControl(db, 'parcelCodes', seller.sellerId, batch.now)]
      : []),
  ]);
  // A pause or smaller limit stops new work. An exact retry can still
  // return the saved count, after rechecking the current shop owner.
  const requireAvailable = () => {
    if (policies.some((control) => !control.enabled))
      throw new ParcelToolError(
        preparing
          ? 'Start each order on its own for this shop.'
          : 'Printing is paused for this shop. Open Orders to prepare each parcel.',
        403,
      );
    if (
      ids.length >
      (preparing
        ? policies[0].setting.rule.preparationLimit!
        : (policies[0].setting.rule.batchLimit ?? 10))
    )
      throw new ParcelToolError(
        'Choose fewer orders and preview them again.',
        400,
      );
  };
  if (!starting) requireAvailable();
  const revision = digest([
    seller.userId,
    seller.sellerId,
    body.paper,
    ids,
    batch.parcels.map((parcel) =>
      parcel ? [parcel.stamps, parcel.slip.printing] : null,
    ),
    policies.map((control) => control.setting.revision),
  ]);
  const rows = batch.parcels.map((parcel) => {
    if (!parcel || (preparing && !parcel.canStart)) return null;
    const code = parcelCode(parcel, seller);
    const label = labels
      ? { code, qr: buildQrSymbol(code), barcode: buildCode39Barcode(code) }
      : null;
    return {
      orderId: parcel.orderId,
      slip: parcel.slip,
      stage: parcel.stage,
      label,
    };
  });
  if (starting) {
    if (
      typeof body.revision !== 'string' ||
      !/^([a-f0-9]{64})$/.test(body.revision)
    )
      throw invalid();
    const requestId = 'bulk-start:' + body.revision;
    const prior = () =>
      commandReceipt(
        db,
        {
          actorId: seller.userId,
          requestId,
          now: batch.now,
          expectedRevision: body.revision as string,
        },
        {
          action: 'order.seller.batch_start',
          subjectType: 'seller',
          subjectId: seller.sellerId,
        },
        { ids },
      );
    const saved = await prior().catch(() => {
      throw stale();
    });
    const replay = async (result: unknown): Promise<ParcelPreview> => {
      await commit(
        db,
        offerGuard(
          db,
          `EXISTS(SELECT 1 FROM seller_profiles s JOIN users u ON u.id=s.user_id
       JOIN user_roles r ON r.user_id=u.id AND r.role='seller' WHERE HEX(s.id)=HEX(?) AND HEX(u.id)=HEX(?) AND HEX(u.auth_subject)=HEX(?) AND s.status='approved' AND u.status='active')`,
          [seller.sellerId, seller.userId, seller.authSubject],
        ),
      );
      return {
        kind: 'preview',
        revision: body.revision as string,
        rows: [],
        started: Number(result),
      };
    };
    if (saved.replayed) return replay(saved.result);
    requireAvailable();
    if (revision !== body.revision || !rows.some(Boolean)) throw stale();
    const statements = batch.guards(true);
    const { stagePackingStart } = await import(
      '../db/repositories/fulfillment'
    );
    const eligible = batch.parcels
      .filter((parcel) => parcel !== null)
      .filter((parcel) => parcel.canStart);
    for (const parcel of eligible) {
      statements.push(
        ...(await stagePackingStart(db, {
          orderId: parcel.orderId,
          sellerId: seller.sellerId,
          actorId: seller.userId,
          itemIds: parcel.itemIds,
          now: batch.now,
          requestId: 'shop-start:' + digest([revision, parcel.orderId]),
        })),
      );
    }
    statements.push(saved.insert(eligible.length), ...policies[0].guards());
    try {
      await commit(db, statements);
    } catch (error) {
      const retry = await prior();
      if (!retry.replayed) throw error;
      return replay(retry.result);
    }
    return { kind: 'preview', revision, rows: [], started: eligible.length };
  }
  if (printing) {
    if (body.revision !== revision || !rows.some(Boolean)) throw stale();
    const statements: D1PreparedStatement[] = [];
    if (labels) {
      const issued = rows.flatMap((row) =>
        row?.label
          ? [
              {
                id: labelKey(row.label.code),
                orderId: row.orderId,
                stage: row.stage,
              },
            ]
          : [],
      );
      for (const row of issued)
        statements.push(
          event(
            db,
            seller,
            row.orderId,
            row.id,
            'shop_label',
            { stage: row.stage },
            'Shop label issued.',
          ),
        );
      // Ignore a retry only when every reference really belongs to this owner
      // and order. Never issue a label on an unrelated journal ID conflict.
      statements.push(
        ...offerGuard(
          db,
          `(SELECT COUNT(*) FROM parcel_operation_events
        WHERE actor_id=? AND action='shop_label' AND (${issued.map(() => '(id=? AND order_id=?)').join(' OR ')}))=?`,
          [
            seller.userId,
            ...issued.flatMap((row) => [row.id, row.orderId]),
            issued.length,
          ],
        ),
      );
    }
    await commit(db, [
      ...statements,
      ...batch.guards(),
      ...policies.flatMap((control) => control.guards()),
    ]);
  }
  return { kind: 'preview', revision, rows };
}

type Pickup = { id: string; tracking: string; grams: number; stamp: string };
// A seller can attest to handing over a weighed, booked parcel. This private
// record is separate from dispatch, collection and the courier's confirmation.
async function pickup(db: D1Database, seller: PackingSeller, parcel: Parcel) {
  if (
    parcel.stage !== 'ready_for_pickup' ||
    !(await packedWeightSchemaAvailable(db))
  )
    return null;
  const now = checkoutCommitClock(db);
  const query = `SELECT j.id,j.tracking_code AS tracking,w.weight_grams AS grams,
    JSON_ARRAY(j.id,j.tracking_code,j.status,j.pickup_window_start,j.pickup_window_end,
      sp.version,sp.method,w.request_id,w.weight_grams,w.recorded_at) AS stamp
    FROM shipping_jobs j JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
    JOIN seller_parcel_weights w ON w.order_id=j.order_id AND w.seller_id=j.seller_id
    WHERE j.order_id=? AND j.seller_id=? AND j.direction='outbound'
      AND (j.status='pickup_scheduled' OR (j.status IN ('pickup_requested','label_pending','label_ready')
        AND j.pickup_window_start IS NOT NULL AND j.pickup_window_end IS NOT NULL))
      AND j.tracking_code IS NOT NULL AND TRIM(j.tracking_code)<>'' AND sp.method='courier'
      AND (j.pickup_window_start IS NULL OR j.pickup_window_start<=${now})
      AND (j.pickup_window_end IS NULL OR j.pickup_window_end>=${now})
      AND w.weight_grams BETWEEN 50 AND 30000 AND w.item_count=?
      AND (SELECT COUNT(*) FROM shipping_jobs all_jobs WHERE all_jobs.order_id=j.order_id
        AND all_jobs.seller_id=j.seller_id AND all_jobs.direction='outbound')=1`;
  const values = [parcel.orderId, seller.sellerId, parcel.itemIds.length];
  const job = await db
    .prepare(query)
    .bind(...values)
    .first<Pickup>();
  if (!job) return null;
  return {
    job,
    guards: () =>
      offerGuard(
        db,
        `EXISTS(SELECT 1 FROM (${query}) current_job WHERE HEX(stamp)=HEX(?))`,
        [...values, job.stamp],
      ),
  };
}

async function scan(
  db: D1Database,
  seller: PackingSeller,
  body: Record<string, unknown>,
): Promise<ParcelScan> {
  const check = body.action === 'check',
    handover = body.action === 'handover';
  exactFields(body, [
    'code',
    ...(check || handover ? ['revision', 'confirmed'] : []),
    ...(handover ? ['tracking'] : []),
  ]);
  const code =
    typeof body.code === 'string'
      ? body.code.trim().replace(/[ -]/g, '').toUpperCase()
      : '';
  if (
    !/^[0-9A-HJKMNP-TV-Z]{16}$/.test(code) ||
    ((check || handover) && body.confirmed !== true)
  )
    throw invalid();
  const row = await db
    .prepare(
      `SELECT order_id AS orderId FROM parcel_operation_events
    WHERE id=? AND actor_id=? AND action='shop_label'`,
    )
    .bind(labelKey(code), seller.userId)
    .first<{ orderId: string }>();
  if (!row) throw missing();
  const batch = await readPackingParcels(db, [row.orderId], seller);
  const [parcel] = batch.parcels;
  const policy = await readControl(
    db,
    'parcelCodes',
    seller.sellerId,
    batch.now,
  );
  if (!policy.enabled)
    throw new ParcelToolError(
      'Scanning is paused. Open the order to prepare it by hand.',
      403,
    );
  if (!parcel || parcelCode(parcel, seller) !== code) throw missing();
  const receipt = await readControl(
    db,
    'parcelHandover',
    seller.sellerId,
    batch.now,
  );
  const assigned = receipt.enabled ? await pickup(db, seller, parcel) : null;
  const fingerprint = digest(parcel.stamps);
  const checkId = 'shop-check:' + code + ':' + fingerprint;
  const receiptId = 'shop-handover:' + digest([row.orderId, seller.sellerId]);
  const revision = digest([
    checkId,
    assigned?.job.stamp,
    policy.setting.revision,
    receipt.setting.revision,
  ]);
  const { results } = await db
    .prepare(
      `SELECT id FROM parcel_operation_events WHERE order_id=? AND actor_id=?
    AND id IN (?,?) AND action IN ('shop_check','shop_handover')`,
    )
    .bind(row.orderId, seller.userId, checkId, receiptId)
    .all<{ id: string }>();
  let checked = results.some((entry) => entry.id === checkId);
  let recorded = results.some((entry) => entry.id === receiptId);
  if (check || handover) {
    if (body.revision !== revision) throw stale();
    const details = { code, stage: parcel.stage, fingerprint };
    const guards = [...policy.guards(), ...batch.guards()];
    if (handover) {
      if (!receipt.enabled)
        throw new ParcelToolError('Recording a pickup receipt is paused.', 403);
      if (!checked || !assigned) throw stale();
      if (
        typeof body.tracking !== 'string' ||
        body.tracking.trim() !== assigned.job.tracking
      )
        throw new ParcelToolError(
          'Check the tracking number on the courier receipt.',
          400,
        );
      await saveEvidence(
        db,
        seller,
        parcel,
        [...guards, ...receipt.guards(), ...assigned.guards()],
        receiptId,
        event(
          db,
          seller,
          row.orderId,
          receiptId,
          'shop_handover',
          {
            ...details,
            grams: assigned.job.grams,
            booking: digest(assigned.job.stamp),
          },
          'Seller confirmed collection against the booked tracking number and packed weight.',
          assigned.job.id,
        ),
        true,
        digest([fingerprint, assigned.job.stamp]),
        batch.now,
      );
      recorded = true;
    } else {
      await saveEvidence(
        db,
        seller,
        parcel,
        guards,
        checkId,
        event(
          db,
          seller,
          row.orderId,
          checkId,
          'shop_check',
          details,
          'Seller matched the label, contents and instructions at this step.',
        ),
        false,
        fingerprint,
        batch.now,
      );
      checked = true;
    }
  }
  return {
    kind: 'scan',
    code,
    revision,
    orderId: row.orderId,
    slip: parcel.slip,
    stage: parcel.stage,
    checked,
    handover: assigned ? { grams: assigned.job.grams, recorded } : null,
  };
}

export async function runParcelTools(
  db: D1Database,
  seller: PackingSeller,
  body: Record<string, unknown>,
) {
  if (
    body.action === 'preview' ||
    body.action === 'print' ||
    body.action === 'prepare'
  )
    return papers(db, seller, body);
  if (body.action === 'scan')
    return withNativeFormLoad(db, ['seller.parcel-evidence'], () =>
      scan(db, seller, body),
    );
  if (body.action === 'check' || body.action === 'handover')
    return scan(db, seller, body);
  throw invalid();
}
