import { readControl, showControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { digestFormRequest } from '../forms/client-submission';
import { can, validateAdminPermissions } from '../marketplace/permissions';
import { offerGuard } from '../products/offer-support';
import {
  assertSimulationAllowed,
  SIMULATED_RECORD_LABEL,
  type RuntimeEnvironment,
} from '../staging/environment';
import {
  getManagedMakerAuthority,
  ManagedMakerAuthorizationError,
  makerMutationGuards,
} from './maker-authority';
import { readUpgradeFees, UpgradeConflict } from './upgrade-fees';
import type {
  OwnerUpgradeOptions,
  StaffUpgradeHelp,
  UpgradeDraft,
  UpgradeQuote,
} from './upgrade-contract';

type Context = {
  sellerId: string;
  actorId: string;
  now: number;
  environment: RuntimeEnvironment;
};
type Help = {
  ownerId: string;
  granted: boolean;
  helperId: string | null;
  helperName: string | null;
  draft: UpgradeDraft | null;
};
const latest = `FROM audit_logs WHERE subject_type='upgrade_help' AND subject_id=? ORDER BY created_at DESC,id DESC LIMIT 1`;
const noRequest = `NOT EXISTS(SELECT 1 FROM seller_route_transition_applications WHERE seller_id=? AND status IN ('submitted','under_review','changes_requested','scheduled'))`;
const changed =
  'This request changed. Refresh to see the latest help and fees.';
const empty = (ownerId: string): Help => ({
  ownerId,
  granted: false,
  helperId: null,
  helperName: null,
  draft: null,
});

// Each grant lasts for one new application. Every change compares the last event
// in the same transaction, including when the grant is consumed on submission.
async function currentHelp(
  db: D1Database,
  sellerId: string,
  ownerId: string,
  now: number,
) {
  const row = await db
    .prepare('SELECT id,created_at AS at,next_json AS data ' + latest)
    .bind(sellerId)
    .first<{ id: string; at: number; data: string }>();
  const saved: Help = row ? JSON.parse(row.data).help : empty(ownerId);
  const help = saved.ownerId === ownerId ? saved : empty(ownerId);
  const revision = row?.id ?? null;
  const guards = () =>
    offerGuard(db, `COALESCE((SELECT id ${latest}),'')=?`, [
      sellerId,
      revision ?? '',
    ]);
  function record(
    actor: string,
    event: string,
    next: Help,
    requestId: string | null,
    digest: string | null,
  ) {
    return db
      .prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,reason,next_json,request_id,created_at)
   VALUES(?,?,?,'upgrade_help',?,?,?,?,?)`)
      .bind(
        crypto.randomUUID(),
        actor,
        'seller.upgrade_help.' + event,
        sellerId,
        'Practice upgrade help ' + event,
        JSON.stringify({
          help: next,
          digest,
          simulationLabel: SIMULATED_RECORD_LABEL,
        }),
        requestId,
        Math.max(now, (row?.at ?? 0) + 1),
      );
  }
  return { help, revision, guards, record };
}
// Only eligible reviewers' public display names and opaque IDs reach the active owner.
export async function reviewers(db: D1Database, ctx: Context) {
  const owner = await getManagedMakerAuthority(db, ctx.actorId, ctx.now).catch(
    (error: unknown) => {
      if (error instanceof ManagedMakerAuthorizationError) return null;
      throw error;
    },
  );
  if (!owner || owner.sellerId !== ctx.sellerId || owner.stage !== 'active')
    return [];
  const users = await db
    .prepare(`SELECT u.id,u.display_name AS name,p.permissions_json AS profile,
    EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND HEX(r.role)=HEX('super_admin')) AS isSuper
    FROM users u
    LEFT JOIN staff_permission_profiles p ON p.user_id=u.id
    WHERE HEX(u.status)=HEX('active') AND u.id<>?
    AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND HEX(r.role) IN (HEX('admin'),HEX('super_admin')))
    ORDER BY u.display_name,u.id`)
    .bind(ctx.actorId)
    .all<{
      id: string;
      name: string;
      profile: string | null;
      isSuper: number;
    }>();
  return users.results.flatMap(({ id, name, profile, isSuper }) => {
    try {
      const permissions =
        isSuper || profile === null
          ? undefined
          : validateAdminPermissions(JSON.parse(profile));
      const role = isSuper ? 'super_admin' : 'admin';
      return can({ role, permissions }, 'seller.application.review')
        ? [{ id, name }]
        : [];
    } catch {
      return [];
    }
  });
}
export async function upgradeOptions(
  db: D1Database,
  ctx: Context,
  showReviewers = false,
) {
  assertSimulationAllowed(ctx.environment);
  const { sellerId, actorId, now } = ctx;
  const [state, price, enabled] = await Promise.all([
    currentHelp(db, sellerId, actorId, now),
    readUpgradeFees(db, now),
    showControl(db, 'upgradeAssistance', sellerId),
  ]);
  const { help, revision } = state;
  const fees = price.policy.fees;
  const waived = fees.waivedShops.includes(sellerId);
  const path = help.draft ? 'assisted' : 'self';
  const quote: UpgradeQuote = {
    path,
    price: fees[path],
    waived,
    due: waived ? 0 : fees[path],
    revision: price.policy.revision,
    helperId: help.draft ? help.helperId : null,
    helperName: help.draft ? help.helperName : null,
  };
  const quoteKey = await digestFormRequest({
    sellerId,
    actorId,
    quote,
    revision,
  });
  const options: OwnerUpgradeOptions = {
    quote,
    quoteKey,
    help: {
      available: enabled,
      granted: help.granted,
      revision,
      draft: help.draft,
      name: help.helperName,
      reviewers:
        showReviewers && enabled && !help.granted
          ? await reviewers(db, ctx)
          : undefined,
      selfPrice: waived ? 0 : fees.self,
      assistedPrice: waived ? 0 : fees.assisted,
    },
  };
  function checkQuote(submitted?: string) {
    // Clients predating the fee editor can submit only the original free path.
    if (
      submitted !== quoteKey &&
      (submitted || quote.revision || help.granted || revision)
    )
      throw new UpgradeConflict(changed);
  }
  function submission(submitted?: string) {
    checkQuote(submitted);
    return [
      ...state.guards(),
      ...offerGuard(db, noRequest, [sellerId]),
      ...(help.granted
        ? [state.record(actorId, 'closed', empty(actorId), null, null)]
        : []),
    ];
  }
  return { options, submission, checkQuote, priceGuards: price.guards };
}
async function assistanceAccess(db: D1Database, ctx: Context) {
  const { actorId, sellerId, now } = ctx;
  assertSimulationAllowed(ctx.environment);
  const staff = await staffMutationGuard(
    db,
    actorId,
    'seller.application.review',
    UpgradeConflict,
  );
  const owner = await db
    .prepare('SELECT user_id AS id FROM seller_profiles WHERE id=?')
    .bind(sellerId)
    .first<{ id: string }>();
  if (!owner || owner.id === actorId)
    throw new UpgradeConflict('The shop owner cannot act as the staff helper.');
  const [state, assistance] = await Promise.all([
    currentHelp(db, sellerId, owner.id, now),
    readControl(db, 'upgradeAssistance', sellerId, now),
  ]);
  if (
    !assistance.enabled ||
    !state.help.granted ||
    state.help.helperId !== actorId
  )
    throw new UpgradeConflict(
      'Staff help is paused or you do not have permission for this draft.',
    );
  const maker = await getManagedMakerAuthority(db, owner.id, now);
  if (maker.sellerId !== sellerId || maker.stage !== 'active')
    throw new UpgradeConflict('The maker must be active.');
  return { state, staff, assistance, ownerId: owner.id };
}
export async function staffUpgradeHelp(
  db: D1Database,
  ctx: Context,
): Promise<StaffUpgradeHelp | null> {
  if (!ctx.environment.simulationAllowed) return null;
  try {
    const { state } = await assistanceAccess(db, ctx);
    return { revision: state.revision!, draft: state.help.draft };
  } catch {
    return null;
  }
}
export function makerChecks(db: D1Database, ctx: Context) {
  return [
    ...makerMutationGuards(db, ctx),
    ...offerGuard(
      db,
      `EXISTS(SELECT 1 FROM seller_participation_profiles WHERE seller_id=? AND application_stage='active' AND participation_route='managed_maker')`,
      [ctx.sellerId],
    ),
  ];
}
export async function upgradeRetry(
  db: D1Database,
  ctx: Context,
  body: Record<string, unknown>,
  subjectType: string,
  subjectId: string,
) {
  const requestId = body.requestId;
  if (
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)
  )
    throw new RangeError('Refresh and try again.');
  const digest = await digestFormRequest({ sellerId: ctx.sellerId, body });
  async function replay() {
    const row = await db
      .prepare(
        'SELECT actor_id AS actor,subject_type AS type,subject_id AS subject,next_json AS data FROM audit_logs WHERE request_id=?',
      )
      .bind(requestId)
      .first<{
        actor: string;
        type: string;
        subject: string;
        data: string | null;
      }>();
    if (!row) return false;
    if (
      row.actor !== ctx.actorId ||
      row.type !== subjectType ||
      row.subject !== subjectId ||
      !row.data ||
      JSON.parse(row.data).digest !== digest
    )
      throw new UpgradeConflict(
        'That request was already used. Refresh and check the latest result.',
      );
    return true;
  }
  async function commit(statements: D1PreparedStatement[]) {
    try {
      await db.batch(statements);
    } catch (error) {
      if (await replay()) return;
      if (/constraint|guard|duplicate entry/i.test(String(error)))
        throw new UpgradeConflict(changed);
      throw error;
    }
  }
  return { replay, commit, digest, requestId };
}
export async function changeUpgradeHelp(
  db: D1Database,
  ctx: Context,
  body: Record<string, unknown>,
  staff = false,
) {
  assertSimulationAllowed(ctx.environment);
  const { sellerId, actorId, now } = ctx;
  const fields = [
    'action',
    'revision',
    'requestId',
    ...(staff
      ? ['legalName', 'registrationAuthority', 'taxMode']
      : body.action === 'grant'
        ? ['helperId']
        : []),
  ];
  if (
    Object.keys(body).some((k) => !fields.includes(k)) ||
    (staff
      ? body.action !== 'suggest'
      : body.action !== 'grant' && body.action !== 'revoke')
  )
    throw new RangeError('Choose a valid help action.');
  const retry = await upgradeRetry(db, ctx, body, 'upgrade_help', sellerId);
  const checks: D1PreparedStatement[] = [];
  const permissions: D1PreparedStatement[] = [];
  let state: Awaited<ReturnType<typeof currentHelp>>, next: Help;
  if (staff) {
    const access = await assistanceAccess(db, ctx);
    state = access.state;
    if (await retry.replay()) return;
    const { legalName, registrationAuthority, taxMode } = body;
    if (
      typeof legalName !== 'string' ||
      typeof registrationAuthority !== 'string' ||
      [legalName, registrationAuthority].some(
        (s) => s.trim().length < 2 || s.length > 191 || /[<>\p{Cc}]/u.test(s),
      ) ||
      (taxMode !== 'PAN' && taxMode !== 'VAT' && taxMode !== 'BOTH')
    )
      throw new RangeError(
        'Check the sample name, registration office and tax choice.',
      );
    const helper = await db
      .prepare('SELECT display_name AS name FROM users WHERE id=?')
      .bind(actorId)
      .first<{ name: string }>();
    next = {
      ...state.help,
      helperId: actorId,
      helperName: helper?.name ?? 'Shop reviewer',
      draft: {
        legalName: legalName.trim(),
        registrationAuthority: registrationAuthority.trim(),
        taxMode,
      },
    };
    permissions.push(...access.assistance.guards());
    checks.push(
      ...access.staff.statements,

      ...makerChecks(db, { ...ctx, actorId: access.ownerId }),
    );
  } else {
    const maker = await getManagedMakerAuthority(db, actorId, now);
    if (maker.stage !== 'active' || maker.sellerId !== sellerId)
      throw new UpgradeConflict('Only the active maker can choose staff help.');
    if (await retry.replay()) return;
    state = await currentHelp(db, sellerId, actorId, now);
    if ((body.action === 'grant') === state.help.granted)
      throw new UpgradeConflict(changed);
    next = { ...empty(actorId), granted: body.action === 'grant' };
    checks.push(...makerChecks(db, ctx));
    if (next.granted) {
      if (
        typeof body.helperId !== 'string' ||
        !body.helperId ||
        body.helperId === actorId
      )
        throw new RangeError('Choose a shop reviewer.');
      const reviewer = await staffMutationGuard(
        db,
        body.helperId,
        'seller.application.review',
        UpgradeConflict,
      );
      const named = await db
        .prepare('SELECT display_name AS name FROM users WHERE id=?')
        .bind(body.helperId)
        .first<{ name: string }>();
      if (!named) throw new UpgradeConflict(changed);
      next.helperId = body.helperId;
      next.helperName = named.name;
      checks.push(...reviewer.statements);
      const control = await readControl(db, 'upgradeAssistance', sellerId, now);
      if (!control.enabled)
        throw new UpgradeConflict(
          'New staff help is paused. You can still turn help off.',
        );
      permissions.push(...control.guards());
    }
  }
  if (body.revision !== state.revision) throw new UpgradeConflict(changed);
  await retry.commit([
    ...checks,
    ...offerGuard(db, noRequest, [sellerId]),
    ...state.guards(),
    state.record(
      actorId,
      String(body.action),
      next,
      retry.requestId,
      retry.digest,
    ),
    ...permissions,
  ]);
}
