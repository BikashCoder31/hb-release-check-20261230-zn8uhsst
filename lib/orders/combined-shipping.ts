/**
 * Combined shipping is a manual warehouse handover for one captured prepaid
 * order. It is off globally by default. Super Admin manages it in the Control
 * Centre. Each shop must also have parcel storage enabled. Availability and
 * scheduled changes use the database clock at commit. Times display in Nepal.
 *
 * Only two independent shops with complete sealed parcels at the same open
 * site qualify. The order owns the buyer and address. The proposal binds
 * those details, the seller weights, parcel versions, bins and receipts in a
 * digest. Changes require a new proposal. The packed weight must include both
 * parcels and fit the existing 30 kg limit. Missing optional weight, partner
 * or delivery failure tables keep new proposals unavailable.
 *
 * Super Admin with order.manage checks the courier's written quote and seal.
 * Another Super Admin checks them independently. Both must still have access
 * at handover. The courier must be active, manual and have a valid HTTPS
 * tracking pattern. Staff check the physical seal, route, quoted weight band
 * and actual pickup receipt outside the app. There is no provider request,
 * pickup scheduling, electronic verification or automatic expense entry.
 * Local staging uses sample references only.
 *
 * Before pickup, cancel the plan only after checking there is no external
 * booking. Approval holds both parcels in storage. A pause stops new handovers
 * while allowing cancellation and tracking of dispatched groups. If the
 * courier already has the goods when a guard fails, keep the plan open,
 * reconcile the original receipt and restore eligibility before recording it.
 * Never arrange a second pickup to resolve a stale screen.
 *
 * One atomic batch records custody release, both tracking records and stock
 * handover. Normal delivery, failure, retry and return rules apply to both
 * parcels together. Each action retains a parcel event and an audited command
 * receipt for exact retries. Existing receipts, charges and seller ownership
 * stay intact. COD, mixed destinations, API couriers, partial delivery and
 * joining different orders are outside this workflow.
 */
import { createHash } from 'node:crypto';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { ncmPartnerName } from '../delivery/ncm-settings';
import { listDeliveryPartners } from '../delivery/partners';
import { partnerTrackingUrl } from '../delivery/partner-tracking';
import {
  nativeCommandProvenance,
  withNativeFormLoad,
} from '../operations/native-form-health';
import {
  combinedParcelStatements,
  ParcelConflictError,
  type ParcelOperation,
} from '../operations/parcels';
import { offerGuard } from '../products/offer-support';
import {
  deliveryFailureSchemaAvailable,
  readDeliveryFailureReason,
} from '../shipping/delivery-failure';
import { isPackedWeightGrams } from '../shipping/packed-weight';
import { packedWeightSchemaAvailable } from '../shipping/packed-weight-storage';
import { commandReceipt } from '../workflows/contracts';
import { combinedEvent, latestCombined } from './combined-shipping-lock';
import { intakeQuery, locations, place, stored } from './parcel-custody';

const changed =
  'The order, quote or parcel changed. Refresh and check both parcels again.';
export class CombinedError extends Error {
  constructor(
    message = changed,
    readonly status = 409,
  ) {
    super(message);
  }
}
class Restricted extends CombinedError {
  constructor() {
    super('Only Super Admin can manage combined shipping.', 403);
  }
}
const authority = (db: D1Database, actor: string) =>
  staffMutationGuard(db, actor, 'order.manage', Restricted, 'super_admin');
const hash = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
const clock = async (db: D1Database) =>
  Number(
    (await db
      .prepare('SELECT ' + checkoutCommitClock(db) + ' AS now')
      .first<{ now: number }>())!.now,
  );

const transitions = {
  propose: ['approve', 'cancel'],
  approve: ['book', 'cancel'],
  book: ['deliver', 'fail'],
  fail: ['retry', 'return_to_origin'],
  retry: ['deliver', 'fail'],
  return_to_origin: ['receive_return'],
  deliver: [],
  receive_return: [],
  cancel: ['propose'],
} as const;
export type CombinedAction = keyof typeof transitions;
type Piece = {
  jobId: string;
  sellerId: string;
  shop: string;
  bin: string;
  grams: number;
  receipt: string;
};
type Snapshot = {
  orderId: string;
  orderNumber: string;
  pieces: Piece[];
  originalPaisa: number;
  identity: string;
};
type Plan = Snapshot & {
  partnerId: string;
  partner: string;
  partnerRevision: number;
  weightGrams: number;
  quotePaisa: number;
  quoteReference: string;
  sealReference: string;
  maker: string;
  reviewer?: string;
  trackingCode?: string;
};
type Event = Plan & {
  id: string;
  action: CombinedAction;
  at: number;
  reason: string;
  failureReason?: string;
};
type History = Record<string, Event | undefined>;
type Row = {
  snapshot: Snapshot;
  plan?: Event;
  expectedRevision: string;
  actions: CombinedAction[];
  blocked: string;
  stage: CombinedAction | 'ready';
};
type Eligible = {
  jobId: string;
  sellerId: string;
  shop: string;
  ownerId: string;
  buyerId: string;
  orderId: string;
  orderNumber: string;
  version: number;
  items: number;
  storageHistory: number;
  grams: number;
  address: string;
  originalPaisa: number;
};
type Pair = {
  snapshot: Snapshot;
  rows: Eligible[];
  guards: () => D1PreparedStatement[];
  availability: () => D1PreparedStatement[];
};
type Partner = {
  id: string;
  name: string;
  revision: number;
  trackingPattern: string;
};
type Job = {
  jobId: string;
  version: number;
  status: string;
  partnerId: string | null;
  trackingCode: string | null;
  sellerId: string;
};
const eventRows = async (db: D1Database, orderId?: string) => {
  const result = await db
    .prepare(`SELECT payload_json AS payload,(SELECT u.display_name FROM users u WHERE u.id=actor_id) AS staffName FROM parcel_operation_events WHERE ${combinedEvent}
 ${orderId ? 'AND order_id=?' : ''} ORDER BY created_at DESC,id DESC`)
    .bind(...(orderId ? [orderId] : []))
    .all<{ payload: string; staffName: string | null }>();
  const history = result.results.map((row) => JSON.parse(row.payload) as Event);
  const latest: History = Object.create(null);
  for (const entry of history) latest[entry.orderId] ??= entry;
  return {
    history: history.slice(0, 60).map((entry, i) => ({
      ...entry,
      by: result.results[i].staffName ?? 'Former staff',
    })),
    latest,
  };
};

async function candidates(
  db: D1Database,
  now: number,
  actor: string,
  control: Awaited<ReturnType<typeof readControl>>,
  orderId?: string,
) {
  // Bind the exact rule that enabled the workspace to the pickup transaction.
  // A second read could guard a newer, paused rule instead.
  const [directory, storedParcels, query] = await Promise.all([
    locations(db),
    stored(db),
    intakeQuery(db),
  ]);
  const sql = `SELECT q.*,w.weight_grams AS grams,o.shipping_address_json AS address,o.delivery_charge_paisa AS originalPaisa
 FROM (${query.sql}) q JOIN orders o ON q.orderId=o.id
 JOIN seller_parcel_weights w ON w.order_id=o.id AND w.seller_id=q.sellerId AND w.item_count=q.items
 JOIN shipping_parcels sp ON sp.shipping_job_id=q.jobId
 WHERE o.payment_mode='prepaid' AND o.payment_status='paid' AND o.cancellation_version=0
 AND o.status IN ('confirmed','packing','ready_for_pickup') AND o.customer_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM payments paid WHERE paid.order_id=o.id AND paid.status='captured'
   AND paid.currency='NPR' AND paid.amount_paisa=o.grand_total_paisa AND paid.amount_paisa>0)
 AND sp.cod_due_paisa=0 AND sp.remitted_paisa=0 AND sp.delivery_partner_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM order_cancellation_reviews r WHERE r.order_id=o.id AND r.status='pending')
 AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.order_id=o.id AND r.status<>'rejected')
 AND NOT EXISTS(SELECT 1 FROM order_items line WHERE line.order_id=o.id AND line.fulfillment_status<>'ready_for_pickup')
 AND (SELECT COUNT(DISTINCT line.seller_id) FROM order_items line WHERE line.order_id=o.id)=2
 AND (SELECT COUNT(*) FROM shipping_jobs j WHERE j.order_id=o.id AND j.direction='outbound')=2
 AND NOT EXISTS(SELECT 1 FROM parcel_courier_costs c WHERE c.shipping_job_id=q.jobId)
 AND EXISTS(SELECT 1 FROM order_items i JOIN order_fulfillment_holds h ON h.order_item_id=i.id
 WHERE i.order_id=o.id AND i.seller_id=q.sellerId AND h.source_type='warehouse_custody' AND h.ended_at IS NULL)`;
  const rows = (
    await db
      .prepare(
        sql +
          (orderId ? ' AND q.orderId=?' : '') +
          ' ORDER BY q.orderId,q.jobId',
      )
      .bind(...(orderId ? [orderId] : []))
      .all<Eligible>()
  ).results;
  const pairs = new Map<string, Pair>();
  for (const [id, two] of Object.entries(
    Object.groupBy(rows, (r) => r.orderId),
  )) {
    if (
      !two ||
      two.length !== 2 ||
      two.some(
        (r) =>
          !isPackedWeightGrams(r.grams) ||
          r.ownerId === actor ||
          r.buyerId === actor,
      )
    )
      continue;
    const [a, b] = two;
    if (
      a.sellerId === b.sellerId ||
      a.ownerId === b.ownerId ||
      two.some((row) => row.buyerId === row.ownerId) ||
      a.buyerId !== b.buyerId ||
      !a.buyerId ||
      !isPackedWeightGrams(a.grams + b.grams)
    )
      continue;
    let address: Record<string, unknown>;
    try {
      address = JSON.parse(a.address);
    } catch {
      continue;
    }
    if (
      !address ||
      !['recipientName', 'phone', 'district', 'municipality', 'locality'].every(
        (k) => typeof address[k] === 'string' && address[k].trim(),
      )
    )
      continue;
    const checks = await Promise.all(
      two.map((row) => readControl(db, 'warehouseCustody', row.sellerId, now)),
    );
    if (!checks.every((c) => c.enabled)) continue;
    const held = storedParcels.filter((s) => s.orderId === id);
    if (held.length !== 2) continue;
    const sites = new Set<string>(),
      pieces: Piece[] = [];
    for (const row of two) {
      const current = held.find(
        (h) => h.jobId === row.jobId && h.items === row.items,
      );
      const bin = directory.data.bins.find(
        (v) => v.enabled && v.id === current?.placeId,
      );
      if (!current || !bin) break;
      sites.add(bin.site);
      pieces.push({
        jobId: row.jobId,
        sellerId: row.sellerId,
        shop: row.shop,
        bin: place(bin),
        grams: row.grams,
        receipt: current.receipt,
      });
    }
    if (sites.size !== 1 || pieces.length !== 2) continue;
    const snapshot = {
      orderId: id,
      orderNumber: a.orderNumber,
      pieces,
      originalPaisa: a.originalPaisa,
      identity: hash([two, pieces]),
    };
    // Storage must be intact before pickup. Shipping and storage rules
    // must still permit handover after both parcels have been updated.
    const availability = () => [
      ...control.guards(),
      ...checks.flatMap((c) => c.guards()),
    ];
    const guards = () => [
      ...directory.guard(),
      ...two.flatMap((row, i) =>
        offerGuard(
          db,
          `EXISTS(${sql} AND q.orderId=? AND q.jobId=? AND q.sellerId=? AND q.ownerId=? AND q.buyerId=? AND q.version=?
    AND q.items=? AND q.storageHistory=? AND w.weight_grams=? AND HEX(o.shipping_address_json)=HEX(?) AND o.delivery_charge_paisa=?
    AND q.items=(SELECT COUNT(DISTINCT line.id) FROM order_items line JOIN order_fulfillment_holds h ON h.order_item_id=line.id
      WHERE line.order_id=o.id AND line.seller_id=q.sellerId AND h.source_type='warehouse_custody' AND h.source_id=? AND h.prevents_handoff=1 AND h.ended_at IS NULL))`,
          [
            id,
            row.jobId,
            row.sellerId,
            row.ownerId,
            row.buyerId,
            row.version,
            row.items,
            row.storageHistory,
            row.grams,
            row.address,
            row.originalPaisa,
            pieces[i].receipt,
          ],
        ),
      ),
    ];
    pairs.set(id, { snapshot, rows: two, guards, availability });
  }
  return pairs;
}

async function combinedCouriers(db: D1Database) {
  const available = await listDeliveryPartners(db, { activeOnly: true });
  return available?.flatMap((p): Partner[] =>
    p.bookingMode === 'manual' &&
    !ncmPartnerName(p.name) &&
    p.trackingPattern &&
    partnerTrackingUrl(p.trackingPattern, 'TEST')
      ? [
          {
            id: p.id,
            name: p.name,
            revision: p.revision,
            trackingPattern: p.trackingPattern,
          },
        ]
      : [],
  );
}

// Check setup uses the same courier rules without loading orders or receipts.
export async function combinedCourierCount(db: D1Database): Promise<number> {
  return (await combinedCouriers(db))?.length ?? 0;
}

async function workspace(
  db: D1Database,
  actor: string,
  now: number,
  orderId?: string,
) {
  const [events, control, weights, available, failure] = await Promise.all([
    eventRows(db, orderId),
    readControl(db, 'combinedShipping', null, now),
    packedWeightSchemaAvailable(db),
    combinedCouriers(db),
    deliveryFailureSchemaAvailable(db),
  ]);
  const partners = available ?? [];
  const ready = !!available && weights && failure;
  const pairs =
    control.enabled && ready
      ? await candidates(db, now, actor, control, orderId)
      : new Map<string, Pair>();
  const rows: Row[] = [],
    activeJobs = new Map<string, Job[]>();
  for (const id of new Set([...Object.keys(events.latest), ...pairs.keys()])) {
    const last = events.latest[id],
      pair = pairs.get(id);
    if (last && (last.action === 'deliver' || last.action === 'receive_return'))
      continue;
    const plan = last && last.action !== 'cancel' ? last : undefined;
    if (!pair && !plan) continue;
    const snapshot = plan ?? pair!.snapshot;
    const stage = plan?.action ?? 'ready';
    let actions: CombinedAction[] = plan
      ? [...transitions[plan.action]]
      : ['propose'];
    let blocked = '';
    if (plan?.trackingCode) {
      const jobs = (
        await db
          .prepare(`SELECT j.id AS jobId,j.status,p.version,j.seller_id AS sellerId,p.delivery_partner_id AS partnerId,j.tracking_code AS trackingCode
      FROM shipping_jobs j JOIN shipping_parcels p ON p.shipping_job_id=j.id WHERE j.order_id=? AND j.direction='outbound' AND p.method='courier' ORDER BY j.id`)
          .bind(id)
          .all<Job>()
      ).results;
      activeJobs.set(id, jobs);
      const expectedStatus =
        plan.action === 'fail'
          ? 'delivery_failed'
          : plan.action === 'return_to_origin'
            ? 'returning'
            : 'dispatched';
      if (
        jobs.length !== 2 ||
        jobs.some(
          (j, i) =>
            j.jobId !== plan.pieces[i].jobId ||
            j.sellerId !== plan.pieces[i].sellerId ||
            j.trackingCode !== plan.trackingCode ||
            j.partnerId !== plan.partnerId ||
            j.status !== expectedStatus,
        )
      ) {
        actions = [];
        blocked =
          'Check the two tracking records with the courier before continuing.';
      }
    } else {
      if (!control.enabled)
        blocked =
          'New handovers are paused. Cancel this plan or ask Super Admin to reopen combined shipping.';
      else if (!pair || pair.snapshot.identity !== snapshot.identity)
        blocked =
          'Check the order and both storage receipts. Cancel the plan if the parcels changed.';
      else if (
        !partners.length ||
        (plan &&
          !partners.some(
            (p) =>
              p.id === plan.partnerId && p.revision === plan.partnerRevision,
          ))
      )
        blocked =
          'Check the active courier and tracking link in Delivery partners.';
      else if (stage === 'propose' && plan?.maker === actor)
        blocked = 'Ask a different Super Admin to check this quote.';
      if (blocked) actions = actions.filter((action) => action === 'cancel');
    }
    const expectedRevision = hash([
      last?.id ?? null,
      snapshot.identity,
      activeJobs.get(id) ?? null,
      plan ? null : partners,
    ]);
    rows.push({ snapshot, plan, stage, actions, expectedRevision, blocked });
  }
  return {
    pairs,
    activeJobs,
    events,
    partners,
    data: {
      active: control.enabled,
      ready,
      rows,
      partners: partners.map(({ id, name }) => ({ id, name })),
      history: events.history,
    },
  };
}
export async function combinedWorkspace(db: D1Database, actor: string) {
  await authority(db, actor);
  return withNativeFormLoad(
    db,
    ['staff.combined-shipping'],
    async () => (await workspace(db, actor, await clock(db))).data,
  );
}
export type CombinedWorkspace = Awaited<ReturnType<typeof combinedWorkspace>>;

const invalid = (
  message = 'Check the order, confirmation and receipt details.',
) => new CombinedError(message, 400);
const reference = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{3,79}$/.test(value);
const changeType = (action: unknown): action is CombinedAction =>
  typeof action === 'string' && Object.hasOwn(transitions, action);
const quoteFields = [
  'partnerId',
  'weightGrams',
  'quotePaisa',
  'quoteReference',
  'sealReference',
];
function validate(input: Record<string, unknown>) {
  const { action, requestId, orderId, jobIds, expectedRevision, reason } =
    input;
  if (
    !changeType(action) ||
    typeof requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(requestId) ||
    input.confirmed !== true ||
    typeof orderId !== 'string' ||
    !orderId ||
    orderId.length > 150 ||
    !Array.isArray(jobIds) ||
    jobIds.length !== 2 ||
    jobIds.some((j) => typeof j !== 'string' || !j || j.length > 150) ||
    typeof expectedRevision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(expectedRevision) ||
    typeof reason !== 'string' ||
    reason.trim().length < 8 ||
    reason.length > 300 ||
    /\p{Cc}/u.test(reason)
  )
    throw invalid();
  const fields = [
    'action',
    'requestId',
    'orderId',
    'jobIds',
    'expectedRevision',
    'confirmed',
    'reason',
    ...(action === 'propose'
      ? quoteFields
      : action === 'book'
        ? ['trackingCode']
        : action === 'fail'
          ? ['failureReason']
          : []),
  ];
  if (Object.keys(input).some((key) => !fields.includes(key))) throw invalid();
  return {
    action,
    requestId: 'combined:' + requestId,
    orderId,
    jobIds,
    expectedRevision,
    reason: reason.trim(),
  };
}
function proposal(
  pair: Pair,
  actor: string,
  input: Record<string, unknown>,
  partners: Partner[],
): Plan {
  const partner = partners.find((p) => p.id === input.partnerId);
  const { weightGrams, quotePaisa, quoteReference, sealReference } = input;
  if (
    !partner ||
    !reference(quoteReference) ||
    !reference(sealReference) ||
    quoteReference === sealReference
  )
    throw invalid(
      'Choose an active courier and enter separate quote and seal numbers.',
    );
  if (
    !isPackedWeightGrams(weightGrams) ||
    weightGrams < pair.snapshot.pieces.reduce((sum, p) => sum + p.grams, 0)
  )
    throw invalid(
      'Weigh both sealed parcels together. The total must include both parcels and stay within 30 kg.',
    );
  if (
    typeof quotePaisa !== 'number' ||
    !Number.isSafeInteger(quotePaisa) ||
    quotePaisa <= 0 ||
    quotePaisa > 100_000_000
  )
    throw invalid('Enter the full courier quote in rupees.');
  return {
    ...pair.snapshot,
    partner: partner.name,
    partnerId: partner.id,
    partnerRevision: partner.revision,
    weightGrams,
    quotePaisa,
    quoteReference,
    sealReference,
    maker: actor,
  };
}
async function preparePickup(
  db: D1Database,
  actor: string,
  pair: Pair,
  partner: Partner,
  plan: Plan,
  tracking: unknown,
  requestId: string,
  now: number,
  reason: string,
  statements: D1PreparedStatement[],
) {
  if (!reference(tracking))
    throw invalid(
      'Enter the tracking number from the courier handover receipt.',
    );
  const url = partnerTrackingUrl(partner.trackingPattern, tracking);
  if (!url) throw invalid('Check the courier tracking number and link.');
  const noDuplicate = `NOT EXISTS(SELECT 1 FROM shipping_jobs WHERE LOWER(TRIM(tracking_code))=LOWER(?))`;
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + noDuplicate)
      .bind(tracking)
      .first())
  )
    throw new CombinedError(
      'That tracking number is already in use. Check the courier receipt.',
    );
  statements.push(...offerGuard(db, noDuplicate, [tracking]));
  for (const [i, row] of pair.rows.entries()) {
    const receipt = plan.pieces[i].receipt;
    const id = requestId + ':assign:' + i;
    // The two existing custody receipts, the parcel updates and the shared
    // handover event commit as one unit. No provider call or new orders.
    statements.push(
      db
        .prepare(`UPDATE order_fulfillment_holds SET ended_at=?,ended_by=?,release_reason=?,revision=revision+1
    WHERE source_type='warehouse_custody' AND source_id=? AND ended_at IS NULL`)
        .bind(now, actor, 'Sealed parcels handed to one courier.', receipt),
      ...offerGuard(
        db,
        `NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h JOIN order_items i ON i.id=h.order_item_id
    WHERE i.order_id=? AND i.seller_id=? AND h.ended_at IS NULL)`,
        [row.orderId, row.sellerId],
      ),
      db
        .prepare(`UPDATE shipping_parcels SET delivery_partner_id=?,method='courier',courier_name=?,tracking_url=?
    WHERE shipping_job_id=? AND version=? AND method IS NULL AND cod_due_paisa=0`)
        .bind(partner.id, partner.name, url, row.jobId, row.version),
      db
        .prepare(
          'UPDATE shipping_jobs SET tracking_code=?,updated_at=? WHERE id=? AND tracking_code IS NULL',
        )
        .bind(tracking, now, row.jobId),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM shipping_jobs j JOIN shipping_parcels p ON p.shipping_job_id=j.id
    WHERE j.id=? AND HEX(j.tracking_code)=HEX(?) AND p.delivery_partner_id=? AND p.method='courier' AND p.rider_user_id IS NULL)`,
        [row.jobId, tracking, partner.id],
      ),
      db
        .prepare(`INSERT INTO parcel_operation_events(id,order_id,shipping_job_id,actor_id,action,payload_json,note,created_at)
    VALUES(?,?,?,?,'assign',?,?,?)`)
        .bind(
          id,
          row.orderId,
          row.jobId,
          actor,
          JSON.stringify({
            method: 'courier',
            deliveryPartnerId: partner.id,
            trackingCode: tracking,
            combinedReceipt: requestId,
          }),
          reason,
          now,
        ),
    );
  }
  return tracking;
}

export async function changeCombinedShipping(
  db: D1Database,
  actor: string,
  input: Record<string, unknown>,
): Promise<Event> {
  const staff = await authority(db, actor);
  const { action, requestId, orderId, jobIds, expectedRevision, reason } =
    validate(input);
  const now = await clock(db);
  const source = {
    action: 'combined.' + action,
    subjectType: 'order',
    subjectId: orderId,
    auditReason: reason,
  };
  const proof = await nativeCommandProvenance(
    db,
    source.action,
    expectedRevision,
  );
  const receipt = async () => {
    try {
      return await commandReceipt(
        db,
        { actorId: actor, requestId, expectedRevision, now },
        source,
        input,
        proof,
      );
    } catch (error) {
      if (String(error).includes('different command content'))
        throw new CombinedError();
      throw error;
    }
  };
  const prior = await receipt();
  if (prior.replayed) return prior.result as Event;
  const state = await workspace(db, actor, now, orderId);
  const row = state.data.rows.find((r) => r.snapshot.orderId === orderId),
    last = state.events.latest[orderId],
    pair = state.pairs.get(orderId);
  if (
    !row ||
    row.expectedRevision !== expectedRevision ||
    row.snapshot.pieces.some((p, i) => p.jobId !== jobIds[i])
  )
    throw new CombinedError();
  if (!row.actions.includes(action))
    throw new CombinedError(row.blocked || changed);
  const plan =
    action === 'propose' && pair
      ? proposal(pair, actor, input, state.partners)
      : row.plan;
  if (!plan) throw new CombinedError();
  const at = Math.max(now, (last?.at ?? 0) + 1);
  const result: Event = { ...plan, id: requestId, action, at, reason };
  // A retry or return gets its own receipt. The prior failure stays in history.
  delete result.failureReason;
  const impartial = `NOT EXISTS(SELECT 1 FROM orders WHERE id=? AND customer_id=?)
 AND NOT EXISTS(SELECT 1 FROM order_items i JOIN seller_profiles s ON s.id=i.seller_id WHERE i.order_id=? AND s.user_id=?)`;
  const actorValues = [orderId, actor, orderId, actor];
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + impartial)
      .bind(...actorValues)
      .first())
  )
    throw new Restricted();
  const availability: D1PreparedStatement[] = [];
  const statements = [
    db
      .prepare('UPDATE orders SET updated_at=updated_at WHERE id=?')
      .bind(orderId),
    ...staff.statements,
    ...offerGuard(db, impartial, actorValues),
    ...offerGuard(db, `COALESCE(${latestCombined('id')},'')=?`, [
      orderId,
      last?.id ?? '',
    ]),
  ];
  if (action === 'propose' || action === 'approve' || action === 'book') {
    const partner = state.partners.find(
      (p) => p.id === plan.partnerId && p.revision === plan.partnerRevision,
    );
    if (!pair || !partner || plan.identity !== pair.snapshot.identity)
      throw new CombinedError();
    if (action === 'approve') {
      if (plan.maker === actor)
        throw new CombinedError(
          'Ask another Super Admin to approve this quote.',
        );
      result.reviewer = actor;
    }
    for (const responsible of new Set([
      plan.maker,
      ...(plan.reviewer ? [plan.reviewer] : []),
    ])) {
      if (responsible !== actor)
        statements.push(...(await authority(db, responsible)).statements);
    }
    availability.push(...pair.availability());
    statements.push(
      ...pair.guards(),
      db
        .prepare('UPDATE delivery_partners SET revision=revision WHERE id=?')
        .bind(partner.id),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM delivery_partners WHERE id=? AND revision=? AND status='in_use' AND booking_mode='manual'
    AND HEX(name)=HEX(?) AND HEX(tracking_pattern)=HEX(?))`,
        [partner.id, partner.revision, partner.name, partner.trackingPattern],
      ),
    );
    if (action === 'book') {
      if (!plan.reviewer || plan.reviewer === plan.maker)
        throw new CombinedError();
      result.trackingCode = await preparePickup(
        db,
        actor,
        pair,
        partner,
        plan,
        input.trackingCode,
        requestId,
        now,
        reason,
        statements,
      );
    }
  }
  if (action !== 'propose' && action !== 'approve' && action !== 'cancel') {
    const jobs = action === 'book' ? pair?.rows : state.activeJobs.get(orderId);
    if (!jobs || jobs.length !== 2 || !result.trackingCode)
      throw new CombinedError();
    if (action === 'fail') {
      const failureReason = readDeliveryFailureReason(input.failureReason);
      if (!failureReason) throw invalid('Choose the reason the courier gave.');
      result.failureReason = failureReason;
    }
    const step = (i: number): ParcelOperation => {
      const job = jobs[i];
      statements.push(
        ...offerGuard(
          db,
          `EXISTS(SELECT 1 FROM shipping_jobs j JOIN shipping_parcels p ON p.shipping_job_id=j.id
    WHERE j.order_id=? AND j.id=? AND j.seller_id=? AND j.direction='outbound' AND p.method='courier' AND p.delivery_partner_id=?
     AND p.cod_due_paisa=0 AND p.rider_user_id IS NULL AND HEX(j.tracking_code)=HEX(?) AND j.status=?)`,
          [
            orderId,
            job.jobId,
            job.sellerId,
            result.partnerId,
            result.trackingCode,
            action === 'book'
              ? 'pickup_requested'
              : state.activeJobs.get(orderId)![i].status,
          ],
        ),
      );
      return {
        jobId: job.jobId,
        version: job.version,
        actorId: actor,
        action: action === 'book' ? 'dispatch' : action,
        requestId: requestId + ':parcel:' + i,
        note: reason,
        now,
        ...(action === 'fail' ? { failureReason: result.failureReason } : {}),
      };
    };
    try {
      statements.push(
        ...(await combinedParcelStatements(db, [step(0), step(1)])),
      );
    } catch (error) {
      if (error instanceof ParcelConflictError)
        throw new CombinedError(error.message);
      throw error;
    }
  }
  statements.push(
    db
      .prepare(`INSERT INTO parcel_operation_events(id,order_id,shipping_job_id,actor_id,action,payload_json,note,created_at)
 VALUES(?,?,?,?,?,?,?,?)`)
      .bind(
        requestId,
        orderId,
        jobIds[0],
        actor,
        'combined_' + action,
        JSON.stringify(result),
        reason,
        at,
      ),
    prior.insert(result),
    ...availability,
  );
  try {
    await db.batch(statements);
  } catch (error) {
    const concurrent = await receipt();
    if (concurrent.replayed) return concurrent.result as Event;
    if (/constraint|guard|held|immutable/i.test(String(error)))
      throw new CombinedError();
    throw error;
  }
  return result;
}
