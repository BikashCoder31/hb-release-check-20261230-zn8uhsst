import type { SellerProofBindings } from '../sellers/proof-storage';
import {
  conversionEvidence,
  prepareEvidence,
  evidenceDocument,
  readAttachment,
  verifyStoredEvidence,
  type EvidenceRecord,
} from './conversion-evidence';
import { conversionPayment, type Allocation } from './conversion-payment';
import {
  paidTiming,
  timingJoin,
  timingSource,
  type TimingRow,
} from './conversion-timing';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import type { RuntimeEnvironment } from '../staging/environment';
import { commandReceipt } from '../workflows/contracts';
import { conversionChecks, type Agreement } from './conversion-checks';
import { makerChecks, reviewers } from './upgrade-assistance';
import {
  makerOwnerPredicate,
  ManagedMakerAuthorizationError,
} from './maker-authority';
import { readUpgradeFees, UpgradeConflict } from './upgrade-fees';
import { independent } from './upgrade-review';
import { liveDigest } from './live-activation-support';

type Context = {
  storage?: SellerProofBindings;
  actorId: string;
  sellerId: string;
  now: number;
  environment: RuntimeEnvironment;
  role: 'owner' | 'admin' | 'super_admin';
};
type Status =
  | 'evidence'
  | 'grant'
  | 'note'
  | 'revoke'
  | 'submit'
  | 'correct'
  | 'cancel'
  | 'reject'
  | 'schedule'
  | 'fee_hold'
  | 'applied';
type Quote = {
  path: 'self' | 'assisted';
  amount: number;
  waived: boolean;
  due: number;
  revision: string | null;
};
type Entry = {
  status: Status;
  event?: 'evidence' | 'verifyEvidence' | 'redoEvidence';
  evidence?: EvidenceRecord | null;
  accountVersion: string | null;
  allocation: Allocation | null;
  owner: string;
  helper: { id: string; name: string } | null;
  note: string;
  quote: Quote;
  agreement: Agreement | null;
  fingerprint: string;
  reviewer: string | null;
  effective: number | null;
};
const source = 'seller_conversion';
const latest =
  "FROM audit_logs WHERE subject_type='seller_conversion' AND subject_id=? ORDER BY created_at DESC,id DESC";
const stale =
  'The shop, agreement or fee changed. Reload this page before continuing.';
const denied = () =>
  new ManagedMakerAuthorizationError(
    'Open this request as the owner, the chosen helper or a Super Admin who does not own this shop.',
  );
const active = (status?: Status) =>
  status === 'submit' ||
  status === 'correct' ||
  status === 'schedule' ||
  status === 'fee_hold';
const native = (ctx: Context) =>
  ctx.environment.kind === 'production' &&
  !ctx.environment.simulationAllowed &&
  ctx.environment.recordLabel === null;
function note(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.trim().length < 8 ||
    value.length > 500 ||
    /[<>\p{Cc}]/u.test(value)
  )
    throw new RangeError(
      'Write a short reason for the maker. Leave out private details.',
    );
  return value.trim();
}
async function inspect(db: D1Database, ctx: Context) {
  if (!native(ctx)) return null;
  const { sellerId, actorId, role, now } = ctx;
  const [control, history, profile] = await Promise.all([
    readControl(db, 'sellerConversion', sellerId, now),
    db
      .prepare(`SELECT a.id,a.created_at AS at,a.command_result_json AS data,
        timing.id AS planId,timing.actor_id AS plannedBy,timing.created_at AS plannedAt,timing.command_result_json AS plan
        FROM audit_logs a ${timingJoin}
        WHERE a.subject_type='seller_conversion' AND a.subject_id=? ORDER BY a.created_at DESC,a.id DESC LIMIT 25`)
      .bind(sellerId)
      .all<{ id: string; at: number; data: string } & TimingRow>(),
    db
      .prepare(
        'SELECT s.user_id AS owner,p.participation_route AS route,p.application_stage AS stage FROM seller_profiles s JOIN seller_participation_profiles p ON p.seller_id=s.id WHERE s.id=?',
      )
      .bind(sellerId)
      .first<{ owner: string; route: string; stage: string }>(),
  ]);
  if (
    !profile ||
    profile.stage !== 'active' ||
    (profile.owner === actorId) !== (role === 'owner') ||
    (!control.enabled && !history.results.length)
  )
    return null;
  const { owner } = profile;
  const head = history.results[0];
  const revision = head?.id ?? null;
  const state: Entry | null = head ? JSON.parse(head.data) : null;
  if (state && state.owner !== owner) return null;
  const record = state?.evidence ?? null;
  const waiting = record?.stage === 'waiting';
  const timing =
    state?.status === 'fee_hold' ? paidTiming(head, state.reviewer) : null;
  const effective = timing?.effective ?? state?.effective ?? null;
  const scheduled = !!timing || state?.status === 'schedule';
  const complete = state?.status === 'applied';
  if (
    complete
      ? profile.route !== 'registered_seller'
      : !(await db
          .prepare('SELECT 1 WHERE ' + makerOwnerPredicate)
          .bind(sellerId, owner, now)
          .first())
  )
    return null;
  // Help grants only a note. A Super Admin checks waiting papers under
  // their separate review permission before returning to the helper view.
  const canHelp = state?.status === 'grant' || state?.status === 'note';
  const assisting =
    canHelp &&
    state.helper?.id === actorId &&
    (role === 'admin' || (role === 'super_admin' && !waiting));
  const staff: D1PreparedStatement[] = [];
  if (role !== 'owner') {
    if (
      !state ||
      (!assisting &&
        (role !== 'super_admin' ||
          (!active(state.status) && !complete && !record)))
    )
      return null;
    const grant = await staffMutationGuard(
      db,
      actorId,
      'seller.application.review',
      ManagedMakerAuthorizationError,
      role,
    );
    const ids = [sellerId, actorId, sellerId, actorId, sellerId, actorId];
    if (
      !(await db
        .prepare('SELECT 1 WHERE ' + independent)
        .bind(...ids)
        .first())
    )
      return null;
    staff.push(...grant.statements, ...offerGuard(db, independent, ids));
  }
  // A pause must leave removal, earlier notes and the submitted quote intact.
  const assistance =
    (role === 'owner' || assisting) && !complete && !active(state?.status)
      ? await readControl(db, 'conversionAssistance', sellerId, now).catch(
          () => null,
        )
      : null;
  const assistanceEnabled = control.enabled && !!assistance?.enabled;
  const savedEvidence =
    record && !complete && !assisting
      ? await conversionEvidence(
          ctx.storage,
          sellerId,
          record,
          record.files.some((f) => f.field === 'representativeIdentity'),
          role === 'owner' &&
            ((control.enabled && !active(state?.status)) ||
              state?.status === 'correct'),
        )
      : null;
  const verified =
    record?.stage === 'verified' && savedEvidence?.details
      ? { record, details: savedEvidence.details }
      : undefined;
  const [price, current, helpers] = await Promise.all([
    readUpgradeFees(db, now, true),
    complete ? null : conversionChecks(db, sellerId, now, verified),
    role === 'owner' && assistanceEnabled ? reviewers(db, ctx) : [],
  ]);
  const evidence =
    savedEvidence ??
    (role === 'owner' && current?.eligible
      ? await conversionEvidence(
          ctx.storage,
          sellerId,
          null,
          current.needsIdentity,
          !!current.prior &&
            ((control.enabled && !active(state?.status)) ||
              state?.status === 'correct'),
        )
      : null);
  const helper =
    state && (canHelp || active(state.status)) ? state.helper : null;
  const path = state?.status === 'note' ? 'assisted' : 'self';
  const waived = price.policy.fees.waivedShops.includes(sellerId);
  const amount = price.policy.fees[path];
  const quote: Quote =
    state && (active(state.status) || complete)
      ? state.quote
      : {
          path,
          amount,
          waived,
          due: waived ? 0 : amount,
          revision: price.policy.revision,
        };
  const fingerprint = current?.fingerprint ?? state?.fingerprint ?? '';
  const payment =
    quote.due && !assisting
      ? await conversionPayment(db, {
          sellerId,
          owner,
          actorId,
          role,
          now,
          due: quote.due,
          hold:
            state?.status === 'fee_hold' && head && state.reviewer
              ? {
                  approvalId: head.id,
                  at: head.at,
                  reviewer: state.reviewer,
                  helper: state.helper?.id ?? null,
                  accountVersion: state.accountVersion,
                  plannedCredit: timing?.credit,
                }
              : null,
          settled: complete ? state?.allocation : null,
        })
      : null;
  const key = await liveDigest({
    timing: timing?.id ?? null,
    payment: payment
      ? [payment.view.stage, payment.accountVersion, payment.match]
      : null,
    sellerId,
    owner,
    revision,
    quote,
    fingerprint,
  });
  const issues = current?.issues.slice() ?? [];
  if (record && !complete && !verified)
    issues.unshift(
      evidence?.stage === 'blocked'
        ? evidence.note
        : waiting
          ? 'Wait for Super Admin to check the business files.'
          : 'Send the corrected business files for review.',
    );
  if (
    state &&
    ['submit', 'schedule', 'fee_hold'].includes(state.status) &&
    state.fingerprint !== fingerprint
  )
    issues.unshift(
      state.status === 'fee_hold'
        ? 'Your records or terms changed. Ask Finance to check any payment before you cancel and resubmit.'
        : 'The evidence or terms changed. A Super Admin must ask the maker to review and submit again.',
    );
  const view = {
    evidence,
    assisting,
    key,
    revision,
    enabled: control.enabled,
    assistanceEnabled,
    payment:
      payment?.view &&
      state?.status === 'fee_hold' &&
      (issues.length || (timing && timing.effective > now))
        ? { ...payment.view, account: undefined, canApply: false }
        : payment?.view,
    assistedDue: waived ? 0 : price.policy.fees.assisted,
    status: scheduled
      ? ('schedule' as const)
      : state?.status === 'evidence'
        ? null
        : (state?.status ?? null),
    note: state?.note ?? '',
    quote,
    helperName: helper?.name ?? null,
    helpers,
    agreement: complete ? state?.agreement : current?.agreement,
    authority: current?.authority,
    effective,
    scheduledReviewer:
      scheduled && role === 'super_admin' && state?.reviewer === actorId,
    scheduleDue: scheduled && effective !== null && effective <= now,
    issues,
    listings: current?.listings ?? [],
    legalName: current?.legalName,
    taxMode: current?.taxMode,
    history: history.results
      .flatMap((row) => {
        const event = JSON.parse(row.data) as Entry;
        if (assisting || event.owner !== owner) return [];
        const plan = paidTiming(row, event.reviewer);
        const step = {
          at: row.at,
          status: event.event ?? event.status,
          note: event.event ? (event.evidence?.note ?? '') : event.note,
          due: event.quote.due,
          effective: event.effective,
        };
        return plan
          ? [
              {
                ...step,
                at: plan.at,
                status: 'schedule' as const,
                note: '',
                effective: plan.effective,
              },
              step,
            ]
          : [step];
      })
      .slice(0, 25),
  };
  return {
    state,
    view,
    helper,
    payment,
    timing,
    owner,
    current,
    price,
    control,
    assistance,
    at: Math.max(now, (timing?.at ?? head?.at ?? 0) + 1),
    guards: () => [
      // Serialize competing requests even when no previous decision exists.
      ...((db as D1Database & { dialect?: string }).dialect === 'mariadb'
        ? [
            db
              .prepare('SELECT id FROM seller_profiles WHERE id=? FOR UPDATE')
              .bind(sellerId),
            db
              .prepare(
                'SELECT seller_id FROM seller_participation_profiles WHERE seller_id=? FOR UPDATE',
              )
              .bind(sellerId),
            db.prepare(
              "SELECT `key` FROM marketplace_settings WHERE `key` IN ('control:sellerConversion','control:conversionAssistance','control:conversionPayments','native:registered-seller-fees') ORDER BY `key` FOR UPDATE",
            ),
          ]
        : []),
      ...staff,
      ...makerChecks(db, { ...ctx, actorId: owner }),
      ...offerGuard(db, `COALESCE((SELECT id ${latest} LIMIT 1),'')=?`, [
        sellerId,
        revision ?? '',
      ]),
      ...(state?.status === 'fee_hold'
        ? offerGuard(
            db,
            `COALESCE((SELECT id FROM audit_logs WHERE subject_type='${timingSource}' AND subject_id=? LIMIT 1),'')=?`,
            [revision, timing?.id ?? ''],
          )
        : []),
    ],
  };
}
export async function conversionPanel(db: D1Database, ctx: Context) {
  const info = await inspect(db, ctx);
  if (!info) return null;
  if (info.view.assisting && !info.view.assistanceEnabled) return null;
  if (
    ctx.role === 'super_admin' &&
    !(info.view.assisting && info.state?.status === 'grant') &&
    info.state?.evidence &&
    !active(info.state.status) &&
    info.state.status !== 'applied' &&
    info.state.evidence.stage !== 'waiting'
  )
    return null;
  // An invited helper can send a note. They cannot see proof, bank facts,
  // the legal name, the maker's accepted document or older decisions.
  if (info.view.assisting)
    return {
      ...info.view,
      evidence: null,
      legalName: undefined,
      taxMode: undefined,
      agreement: null,
      issues: [],
      listings: [],
      history: [],
      authority: undefined,
      helpers: [],
    };
  return info.view;
}
export type ConversionPanel = NonNullable<
  Awaited<ReturnType<typeof conversionPanel>>
>;

export async function changeConversion(
  db: D1Database,
  ctx: Context,
  body: Record<string, unknown>,
) {
  const info = await inspect(db, ctx);
  if (!info) throw denied();
  const { owner, state, view, price, control, at, current } = info;
  const { action, requestId, revision } = body;
  const { actorId, role, sellerId, now } = ctx;
  if (
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId) ||
    typeof action !== 'string' ||
    (revision !== null &&
      (typeof revision !== 'string' || revision.length !== 36))
  )
    throw new RangeError('Reopen this request.');
  const actions =
    role === 'owner'
      ? ['grant', 'revoke', 'submit', 'cancel']
      : role === 'admin'
        ? ['note']
        : [
            'note',
            'correct',
            'reject',
            'approve',
            'apply',
            'schedule',
            'verifyEvidence',
            'redoEvidence',
          ];
  if (!actions.includes(action)) throw denied();
  const planPayment = action === 'schedule';
  if (planPayment && !revision) throw new UpgradeConflict(stale);
  const checking = action === 'verifyEvidence' || action === 'redoEvidence';
  const optional = checking
    ? action === 'verifyEvidence'
      ? ['verified', 'note']
      : ['note']
    : action === 'grant'
      ? ['helperId']
      : action === 'submit'
        ? ['context', 'accepted', 'sameOwner']
        : action === 'approve'
          ? ['note', 'effective', 'verified', 'products']
          : planPayment
            ? ['effective']
            : ['correct', 'reject', 'note'].includes(action)
              ? ['note']
              : [];
  if (
    Object.keys(body).some(
      (k) =>
        !['action', 'requestId', 'revision', 'key', ...optional].includes(k),
    )
  )
    throw new RangeError('Use only the details on this form.');
  const status: Status = checking
    ? (state?.status ?? 'evidence')
    : action === 'approve'
      ? view.quote.due
        ? 'fee_hold'
        : body.effective === null
          ? 'applied'
          : 'schedule'
      : action === 'apply'
        ? 'applied'
        : (action as Status);
  const read = () =>
    commandReceipt(
      db,
      { actorId, requestId, expectedRevision: revision, now: at },
      {
        action: 'seller.conversion.' + (checking ? action : status),
        subjectType: planPayment ? timingSource : source,
        subjectId: planPayment ? revision! : sellerId,
      },
      planPayment ? { sellerId, ...body } : body,
    ).catch((e: unknown) => {
      if (e instanceof Error && e.message.includes('already used'))
        throw new UpgradeConflict(stale);
      throw e;
    });
  const receipt = await read();
  if (receipt.replayed) return;
  if (action === 'note' && !view.assisting) throw denied();
  if (!current || view.revision !== revision || body.key !== view.key)
    throw new UpgradeConflict(stale);
  const continuing = state?.status === 'correct';
  const open = active(state?.status);
  const guarded =
    [
      'grant',
      'note',
      'approve',
      'apply',
      'schedule',
      'verifyEvidence',
    ].includes(action) ||
    (action === 'submit' && !continuing);
  if (guarded && !control.enabled)
    throw new UpgradeConflict(
      'Super Admin paused new requests and activation. The existing record stays saved.',
    );
  const staffHelp = action === 'grant' || action === 'note';
  if (staffHelp && !view.assistanceEnabled)
    throw new UpgradeConflict(
      'Staff help is paused. The owner can still remove help or send the request.',
    );
  // The help control already guards its parent activation rule.
  const permission = staffHelp ? info.assistance : guarded ? control : null;
  const statements = [...info.guards(), ...(permission?.guards() ?? [])];
  const next: Entry = {
    evidence: ['cancel', 'reject'].includes(action)
      ? null
      : (state?.evidence ?? null),
    owner,
    status,
    accountVersion:
      status === 'fee_hold'
        ? (info.payment?.accountVersion ?? null)
        : (state?.accountVersion ?? null),
    allocation: null,
    helper: info.helper,
    quote: view.quote,
    note: '',
    agreement: open ? state!.agreement : null,
    fingerprint: current.fingerprint,
    reviewer: null,
    effective: null,
  };
  function planStart(start: unknown) {
    if (
      typeof start !== 'number' ||
      !Number.isSafeInteger(start) ||
      start <= at ||
      start > now + 366 * 86400000
    )
      throw new RangeError('Choose a future Nepal time within one year.');
    statements.push(
      ...offerGuard(db, checkoutCommitClock(db) + ' < ?', [start]),
    );
    return start;
  }
  if (checking) {
    const record = state?.evidence;
    if (
      !state ||
      record?.stage !== 'waiting' ||
      !current ||
      role !== 'super_admin'
    )
      throw denied();
    const verify = action === 'verifyEvidence';
    if (verify) {
      if (
        body.verified !== true ||
        !current.eligible ||
        !current.reviewableOwner ||
        !current.prior ||
        !view.evidence?.details ||
        current.businessSource !== record.source
      )
        throw new UpgradeConflict(
          'Check the current owner, business, tax and bank proof before confirming.',
        );
      await verifyStoredEvidence(ctx.storage, sellerId, record);
      for (const file of record.files) {
        const opened =
          "EXISTS(SELECT 1 FROM audit_logs WHERE actor_id=? AND subject_type='conversion_file' AND subject_id=? AND action='seller.conversion.opened' AND next_json=?)";
        const args = [actorId, file.id, JSON.stringify({ revision, sellerId })];
        if (
          !(await db
            .prepare('SELECT 1 WHERE ' + opened)
            .bind(...args)
            .first())
        )
          throw new UpgradeConflict(
            'Open each business file before confirming.',
          );
        statements.push(...offerGuard(db, opened, args));
      }
      statements.push(...current.evidenceGuards());
    }
    next.note = state.note;
    next.event = verify ? 'verifyEvidence' : 'redoEvidence';
    next.evidence = {
      ...record,
      stage: verify ? 'verified' : 'redo',
      note: note(body.note),
      reviewedAt: at,
      reviewedBy: actorId,
    };
  } else if (action === 'grant') {
    if (state?.evidence?.stage === 'waiting') throw denied();
    const helper = view.helpers.find((h) => h.id === body.helperId);
    if (!helper || open) throw denied();
    next.helper = helper;
    statements.push(
      ...(
        await staffMutationGuard(
          db,
          helper.id,
          'seller.application.review',
          ManagedMakerAuthorizationError,
        )
      ).statements,
    );
  } else if (action === 'revoke' || action === 'cancel') {
    if (action === 'revoke' ? open || !info.helper : !open && !state?.evidence)
      throw denied();
    next.helper = null;
  } else if (action === 'note') {
    next.note = note(body.note);
  } else if (action === 'correct' || action === 'reject') {
    if (!state || !['submit', 'schedule'].includes(state.status))
      throw denied();
    next.note = note(body.note);
    next.reviewer = actorId;
  } else {
    if (view.issues.length) throw new UpgradeConflict(view.issues[0]);
    statements.push(...current.guards());
    if (action === 'submit') {
      if (open && !continuing) throw new UpgradeConflict(stale);
      if (
        body.context !== current.agreement.context ||
        body.accepted !== true ||
        body.sameOwner !== true
      )
        throw new RangeError(
          'The owner must personally confirm authority and accept the current agreement.',
        );
      if (!continuing) statements.push(...price.guards());
      if (next.quote.path === 'assisted' && !continuing) {
        if (!info.helper) throw denied();
        statements.push(
          ...(
            await staffMutationGuard(
              db,
              info.helper.id,
              'seller.application.review',
              ManagedMakerAuthorizationError,
            )
          ).statements,
        );
      } else if (next.quote.path === 'self') next.helper = null;
      next.agreement = {
        ...current.agreement,
        acceptedAt: now,
        acceptedBy: owner,
      };
    } else {
      if (
        !state?.agreement ||
        state.agreement.acceptedBy !== owner ||
        state.agreement.context !== current.agreement.context
      )
        throw denied();
      next.reviewer = actorId;
      if (action === 'approve') {
        if (
          state.status !== 'submit' ||
          body.verified !== true ||
          JSON.stringify(body.products) !==
            JSON.stringify(current.listings.map((p) => p.id))
        )
          throw new UpgradeConflict(
            'Review every affected listing, owner, tax and receiving account first.',
          );
        next.note = note(body.note);
        const start = body.effective;
        if (start !== null) {
          if (view.quote.due)
            throw new RangeError(
              'Approve first. Choose a time after Finance verifies the fee.',
            );
          next.effective = planStart(start);
        }
      } else if (planPayment) {
        if (
          state.status !== 'fee_hold' ||
          info.timing ||
          !view.quote.due ||
          !info.payment?.verify ||
          !info.payment.match
        )
          throw new UpgradeConflict(
            'Only the approving Super Admin can choose a time after Finance verifies one full credit.',
          );
        next.effective = planStart(body.effective);
        statements.push(...(await info.payment.verify()));
      } else {
        if (view.status === 'schedule') {
          if (!view.scheduleDue || !view.scheduledReviewer || !view.effective)
            throw new UpgradeConflict(
              'Wait for the scheduled time and original reviewer.',
            );
          next.effective = view.effective;
          statements.push(
            ...offerGuard(db, checkoutCommitClock(db) + ' >= ?', [
              view.effective,
            ]),
          );
        } else if (state.status !== 'fee_hold') {
          throw new UpgradeConflict(
            'Wait for the scheduled time and original reviewer.',
          );
        }
        if (state.status === 'fee_hold') {
          if (!info.payment?.allocate || !view.quote.due)
            throw new UpgradeConflict(
              'Finance must first verify one full bank credit for this approval. Never pay twice.',
            );
          const payment = await info.payment.allocate();
          statements.push(...payment.statements);
          next.allocation = payment.allocation;
        }
        next.note = state.note;
      }
      if (status === 'applied') {
        if (next.quote.due !== 0 && !next.allocation)
          throw new UpgradeConflict(
            'A verified payment is required. Collection is unavailable.',
          );
        statements.push(
          ...(await current.activate(
            owner,
            actorId,
            state.agreement,
            now,
            requestId,
          )),
        );
      }
    }
  }
  try {
    await db.batch([
      ...statements,
      receipt.insert(
        planPayment
          ? {
              credit: info.payment!.match,
              effective: next.effective,
            }
          : {
              ...next,
              previousRoute: current.prior,
              reviewedListings: action === 'approve' ? current.listings : [],
              simulationLabel: null,
            },
      ),
    ]);
  } catch (error) {
    if ((await read()).replayed) return;
    if (/constraint|conflict|guard/i.test(String(error)))
      throw new UpgradeConflict(stale);
    throw error;
  }
}

export async function applyDueConversions(
  db: D1Database,
  environment: RuntimeEnvironment,
  now: number,
  deadline: number,
  storage?: SellerProofBindings,
) {
  if (
    environment.kind !== 'production' ||
    environment.simulationAllowed ||
    environment.recordLabel !== null
  )
    return 0;
  const json =
    (db as D1Database & { dialect?: string }).dialect === 'mariadb'
      ? 'JSON_VALUE'
      : 'json_extract';
  // A paused or ineligible shop must not permanently occupy an early queue slot.
  const rows = await db
    .prepare(`SELECT a.id,a.actor_id AS reviewer,a.subject_id AS sellerId FROM audit_logs a ${timingJoin} WHERE a.subject_type='seller_conversion'
   AND (a.action='seller.conversion.schedule' OR timing.id IS NOT NULL)
   AND ${json}(COALESCE(timing.command_result_json,a.command_result_json),'$.effective')<=?
   AND NOT EXISTS(SELECT 1 FROM audit_logs n WHERE n.subject_type=a.subject_type AND n.subject_id=a.subject_id AND
     (n.created_at>a.created_at OR (n.created_at=a.created_at AND n.id>a.id)))
   ORDER BY ${json === 'JSON_VALUE' ? 'RAND()' : 'RANDOM()'} LIMIT 10`)
    .bind(now)
    .all<{ id: string; reviewer: string; sellerId: string }>();
  let applied = 0;
  for (const row of rows.results) {
    if (Date.now() >= deadline) break;
    const ctx: Context = {
      role: 'super_admin',
      actorId: row.reviewer,
      storage,
      sellerId: row.sellerId,
      environment,
      now,
    };
    try {
      const view = await conversionPanel(db, ctx);
      if (
        !view?.enabled ||
        view.revision !== row.id ||
        view.issues.length ||
        !view.scheduleDue ||
        (view.quote.due && !view.payment?.canApply)
      )
        continue;
      await changeConversion(db, ctx, {
        action: 'apply',
        revision: row.id,
        key: view.key,
        requestId: 'scheduled_' + row.id,
      });
      applied++;
    } catch (error) {
      if (
        !(
          error instanceof ManagedMakerAuthorizationError ||
          error instanceof UpgradeConflict
        )
      )
        throw error;
    }
  }
  return applied;
}

export async function sendConversionEvidence(
  db: D1Database,
  ctx: Context,
  data: FormData,
) {
  if (ctx.role !== 'owner') throw denied();
  const info = await inspect(db, ctx);
  if (!info || !info.current || !ctx.storage) throw denied();
  const { current, view, state, owner, at } = info;
  const { sellerId, actorId } = ctx;
  const prepared = await prepareEvidence(data);
  const { command } = prepared;
  const { key, revision, requestId } = command;
  if (
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId) ||
    (revision !== null && typeof revision !== 'string')
  )
    throw new RangeError('Reopen this request.');
  const read = () =>
    commandReceipt(
      db,
      { actorId, requestId, expectedRevision: revision, now: at },
      {
        subjectId: sellerId,
        subjectType: source,
        action: 'seller.conversion.evidence',
      },
      command,
    ).catch(() => {
      throw new UpgradeConflict(stale);
    });
  const receipt = await read();
  if (receipt.replayed) return;
  if (
    !current.prior ||
    !current.eligible ||
    !view.evidence?.canUpload ||
    revision !== view.revision ||
    key !== view.key
  )
    throw new UpgradeConflict(stale);
  const continuing = state?.status === 'correct';
  const evidence = await prepared.store(
    db,
    ctx.storage,
    sellerId,
    owner,
    at,
    current.businessSource,
    current.needsIdentity,
    state?.evidence ?? null,
  );
  const next: Entry = {
    owner,
    status:
      continuing || state?.status === 'grant' || state?.status === 'note'
        ? state!.status
        : 'evidence',
    event: 'evidence',
    helper: info.helper,
    note: state?.note ?? '',
    quote: view.quote,
    agreement: continuing ? state.agreement : null,
    fingerprint: current.fingerprint,
    accountVersion: null,
    allocation: null,
    reviewer: null,
    effective: null,
    evidence,
  };
  try {
    await db.batch([
      ...info.guards(),
      ...(continuing ? [] : info.control.guards()),
      ...current.evidenceGuards(),
      receipt.insert({ ...next, simulationLabel: null }),
    ]);
  } catch (error) {
    if ((await read()).replayed) return;
    if (/constraint|conflict|guard/i.test(String(error)))
      throw new UpgradeConflict(stale);
    throw error;
  }
}

export async function reviewConversionFile(
  db: D1Database,
  ctx: Context,
  field: string | null,
  revision: string | null,
  confirm: () => Promise<void>,
) {
  if (ctx.role !== 'super_admin' || !ctx.storage || !revision) throw denied();
  const info = await inspect(db, ctx);
  const evidence = info?.state?.evidence;
  const file = evidence?.files.find((f) => f.field === field);
  if (
    !info ||
    !file ||
    info.view.revision !== revision ||
    !(
      evidence?.stage === 'waiting' ||
      (evidence?.stage === 'verified' && active(info.state?.status))
    ) ||
    !info.current
  )
    throw denied();
  const { sellerId, actorId } = ctx;
  const attachment = await readAttachment(ctx.storage, sellerId, file);
  await confirm();
  await db.batch([
    ...info.guards(),
    db
      .prepare(
        "INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,next_json,created_at) VALUES(?,?,'seller.conversion.opened','conversion_file',?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        actorId,
        file.id,
        JSON.stringify({ revision, sellerId }),
        ctx.now,
      ),
  ]);
  return {
    bytes: new Uint8Array(attachment.bytes),
    document: evidenceDocument(sellerId, file),
  };
}
