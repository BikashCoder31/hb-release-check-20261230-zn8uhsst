import { readControl } from '@/lib/control-centre/access';
import { paymentGuard } from '../payments/manual-receipts';
import {
  managedLiveAuthority,
  ManagedLiveError,
  liveDigest,
  liveText,
} from './live-activation-support';
import {
  getManagedClearanceScope,
  type ManagedClearanceScope,
} from './live-clearance';
import { readManagedLiveFinancialReadiness } from './live-billing';
import {
  currentApproval,
  programmeDigest,
  programmeGuard,
  programmeIssue,
  programmeLock,
} from './live-company-policy';

export type FirstOpeningPreview = {
  scopeDigest: string;
  approvalId: string;
  eligibility: string;
  maker: string;
  payee: string;
  reference: string;
  issuer: string;
};

export type FirstOpeningConsent = {
  scopeDigest: string;
  approvalId: string;
  supplierRegistrationTaxAssessmentConfirmed: true;
  ownershipConfirmed: true;
  payoutBeneficiaryConfirmed: true;
  termsLocation: string;
};

// Only the named shop, owner, identity, payee, accepted terms and company decision
// can use this approval. Product, bank and ID review progress are checked again
// on publication and cannot themselves confer permission to open.
export function firstOpeningDigest(scope: ManagedClearanceScope) {
  return liveDigest({
    purpose: 'first-product-opening-v1',
    material: scope.materialScopeDigest,
    identityRevision: scope.sources.identityRevision,
    acceptedTerms: scope.acceptedTerms?.detailId,
    offer: scope.currentOffer.id,
  });
}

export function parseFirstOpeningConsent(input: unknown): FirstOpeningConsent {
  const invalid = () =>
    new ManagedLiveError(
      'Check this maker, the agreement and who will be paid before choosing automatic opening.',
      400,
    );
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw invalid();
  const c = input as Record<string, unknown>;
  if (
    Object.keys(c).length !== 6 ||
    typeof c.scopeDigest !== 'string' ||
    typeof c.approvalId !== 'string' ||
    c.supplierRegistrationTaxAssessmentConfirmed !== true ||
    c.ownershipConfirmed !== true ||
    c.payoutBeneficiaryConfirmed !== true
  )
    throw invalid();
  return {
    scopeDigest: c.scopeDigest,
    approvalId: c.approvalId,
    supplierRegistrationTaxAssessmentConfirmed:
      c.supplierRegistrationTaxAssessmentConfirmed,
    ownershipConfirmed: c.ownershipConfirmed,
    payoutBeneficiaryConfirmed: c.payoutBeneficiaryConfirmed,
    termsLocation: liveText(
      c.termsLocation,
      'location of the agreed terms',
      8,
      240,
    ),
  };
}

const completeRegistration = `NOT EXISTS (SELECT 1 FROM seller_registration_intakes r
  WHERE r.seller_id=? AND (r.user_id<>? OR r.review_ready<>1))`;
export const noEarlierDecision = `NOT EXISTS (SELECT 1 FROM managed_live_activation_decisions WHERE seller_id=?)
  AND NOT EXISTS (SELECT 1 FROM managed_live_clearances WHERE seller_id=?)`;

async function approvalForScope(
  db: D1Database,
  scope: ManagedClearanceScope,
  now: number,
) {
  if (
    programmeIssue(scope) ||
    !scope.acceptedTerms ||
    !scope.material.beneficiaryIdentity.holder.trim()
  )
    return null;
  const financial = await readManagedLiveFinancialReadiness(db, scope, now);
  if (!financial.ready || !financial.scope) return null;
  const digest = await programmeDigest(scope, financial.scope);
  const approval = await currentApproval(db, digest, now);
  return approval
    ? {
        approval,
        digest,
        financialScope: financial.scope,
        guards: financial.guards,
      }
    : null;
}

// A preview never creates a clearance. At this point the seller and ID
// approvals may still be pending in the same Super Admin form.
async function openingOffer(
  db: D1Database,
  actorId: string,
  sellerId: string,
  now: number,
) {
  const authority = await managedLiveAuthority(db, actorId, sellerId);
  const scope = await getManagedClearanceScope(db, sellerId, now);
  if (
    scope.seller.stage !== 'under_review' ||
    scope.seller.status !== 'under_review'
  )
    return null;
  const financial = await approvalForScope(db, scope, now);
  if (!financial) return null;
  const { approval, digest, financialScope } = financial;
  const eligibility = completeRegistration + ' AND ' + noEarlierDecision;
  const values = [sellerId, scope.ownerId, sellerId, sellerId];
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + eligibility)
      .bind(...values)
      .first())
  )
    return null;
  const preview: FirstOpeningPreview = {
    scopeDigest: await firstOpeningDigest(scope),
    approvalId: approval.id,
    eligibility: approval.eligibility,
    maker: scope.seller.legalName,
    payee: scope.material.beneficiaryIdentity.holder,
    reference: approval.externalReference,
    issuer: approval.issuer,
  };
  const guards = [
    ...authority,
    ...programmeLock(db, financialScope.id),
    ...programmeGuard(db, digest, approval.id),
    ...financial.guards,
    ...paymentGuard(db, eligibility, values),
  ];
  return { preview, guards, scope };
}

export async function firstOpeningPreview(
  db: D1Database,
  actorId: string,
  sellerId: string,
  now: number,
): Promise<FirstOpeningPreview | null> {
  if (!(await readControl(db, 'opening', sellerId)).enabled) return null;
  const offer = await openingOffer(db, actorId, sellerId, now);
  if (!offer) return null;
  await db.batch(offer.guards);
  return offer.preview;
}

export async function prepareFirstOpeningConsent(
  db: D1Database,
  actorId: string,
  sellerId: string,
  now: number,
  consent: unknown,
) {
  const control = await readControl(db, 'opening', sellerId);
  if (!control.enabled) throw new ManagedLiveError('Automatic opening is off for this shop. Choose manual opening.');
  const record = parseFirstOpeningConsent(consent);
  const offer = await openingOffer(db, actorId, sellerId, now);
  if (
    !offer ||
    record.scopeDigest !== offer.preview.scopeDigest ||
    record.approvalId !== offer.preview.approvalId
  )
    throw new ManagedLiveError(
      'The shop or company approval changed. Refresh and check the current details.',
    );
  const { guards, scope } = offer;
  guards.push(...control.guards());
  // The application update increments the participation version before these
  // guards run. They are committed together with the private seller decision.
  guards.push(
    ...paymentGuard(
      db,
      `EXISTS (SELECT 1 FROM seller_profiles s
    JOIN seller_protected_revisions v ON v.seller_id=s.id
    JOIN seller_participation_profiles p ON p.seller_id=s.id
    WHERE s.id=? AND s.user_id=? AND v.identity_revision=? AND v.bank_revision=?
      AND p.participation_route='managed_maker' AND p.application_stage='approved_for_activation' AND p.version=?)`,
      [
        sellerId,
        scope.ownerId,
        scope.sources.identityRevision,
        scope.sources.bankRevision,
        scope.seller.participationVersion + 1,
      ],
    ),
  );
  return { record, guards };
}

// Match the approval actually attached to this seller. Never infer consent
// from a role, a generic review note or another maker's earlier approval.
const approvedShop = `FROM seller_profiles s
  JOIN seller_participation_profiles p ON p.seller_id=s.id
  LEFT JOIN audit_logs a ON a.subject_type='seller' AND a.subject_id=s.id
    AND a.actor_id=s.reviewed_by AND a.request_id=s.review_request_id
    AND a.action='seller.application.approved_for_activation'
  WHERE s.id=? AND p.participation_route='managed_maker' AND p.application_stage='approved_for_activation'`;

export async function firstOpeningDecision(db: D1Database, sellerId: string) {
  return db
    .prepare(
      `SELECT a.id,a.next_json AS details,a.actor_id AS reviewer,s.user_id AS ownerId ${approvedShop} LIMIT 1`,
    )
    .bind(sellerId)
    .first<{
      id: string | null;
      details: string | null;
      reviewer: string | null;
      ownerId: string;
    }>();
}

export function decisionGuards(
  db: D1Database,
  sellerId: string,
  decision: { id: string; ownerId: string; reviewer: string; details: string },
) {
  return paymentGuard(
    db,
    `EXISTS (SELECT 1 ${approvedShop} AND a.id=? AND a.actor_id=? AND a.next_json=?)
    AND ${completeRegistration}`,
    [
      sellerId,
      decision.id,
      decision.reviewer,
      decision.details,
      sellerId,
      decision.ownerId,
    ],
  );
}

// Only share the choice, never the seller's private assessment or location.
export async function firstOpeningHint(
  db: D1Database,
  actorId: string,
  sellerId: string,
  now: number,
  current?: { scope: ManagedClearanceScope; approvalId: string | null },
): Promise<'manual' | 'planned' | 'ask_admin' | 'recheck' | null> {
  const decision = await firstOpeningDecision(db, sellerId);
  if (!decision) return null;
  try {
    await managedLiveAuthority(db, actorId, sellerId);
  } catch (error) {
    if (error instanceof ManagedLiveError && error.status === 403)
      return 'ask_admin';
    throw error;
  }
  const saved = decision.details && JSON.parse(decision.details).firstOpening;
  if (!saved || !(await readControl(db, 'opening', sellerId)).enabled) return 'manual';
  const record = parseFirstOpeningConsent(saved);
  const scope =
    current?.scope ?? (await getManagedClearanceScope(db, sellerId, now));
  const approvalId = current
    ? current.approvalId
    : (await approvalForScope(db, scope, now))?.approval.id;
  if (
    record.approvalId !== approvalId ||
    record.scopeDigest !== (await firstOpeningDigest(scope))
  )
    return 'recheck';
  if (
    !decision.reviewer ||
    !(await db
      .prepare(
        'SELECT 1 WHERE ' + noEarlierDecision + ' AND ' + completeRegistration,
      )
      .bind(sellerId, sellerId, sellerId, decision.ownerId)
      .first())
  )
    return 'recheck';
  if (decision.reviewer !== actorId) {
    try {
      await managedLiveAuthority(db, decision.reviewer, sellerId);
    } catch (error) {
      if (error instanceof ManagedLiveError && error.status === 403)
        return 'recheck';
      throw error;
    }
  }
  return 'planned';
}
