import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import {
  getRegisteredSellerTerms,
  prepareSellerCommissionAcceptance,
  type RegisteredSellerTerms,
} from '../db/repositories/marketplace-settings';
import { payoutRegistrationGuards } from '../payments/payout-registration-readiness';
import { offerGuard } from '../products/offer-support';
import { publicCatalogueInventory } from '../products/public-catalogue-query';
import { liveDigest } from './live-activation-support';
import type { CheckedBusiness } from './conversion-evidence';
import { activateBusiness } from './conversion-identity';
import { assessUpgrade } from './upgrade-assessment';
import { UpgradeConflict } from './upgrade-fees';

const protectedSeller = `SELECT p.version,p.commercial_model AS model,p.invoice_issuer_reference AS issuer,
 p.legal_seller_reference AS oldMerchant,p.payout_beneficiary_reference AS previousPayee,i.version AS intakeVersion
 FROM seller_profiles s JOIN seller_participation_profiles p ON p.seller_id=s.id
 JOIN seller_registration_intakes i ON i.seller_id=s.id AND i.user_id=s.user_id AND i.review_ready=1
 WHERE s.id=? AND s.status IN ('under_review','approved') AND p.participation_route='managed_maker' AND p.application_stage='active'
 AND NOT EXISTS(SELECT 1 FROM seller_route_transition_applications t WHERE t.seller_id=s.id AND t.status IN ('submitted','under_review','scheduled','changes_requested','applied'))
 AND NOT EXISTS(SELECT 1 FROM audit_logs a WHERE a.subject_id=s.id AND a.action='managed_maker.simulation_activated')
 AND NOT EXISTS(SELECT 1 FROM seller_protected_change_cases c WHERE c.seller_id=s.id AND c.status='open')
 AND NOT EXISTS(SELECT 1 FROM seller_recovery_cases c WHERE c.seller_id=s.id AND c.state NOT IN ('recovered','absorbed','closed_no_balance'))
 AND NOT EXISTS(SELECT 1 FROM payout_transfer_packets x WHERE x.seller_id=s.id AND x.state NOT IN ('paid','void','failed'))
 AND NOT EXISTS(SELECT 1 FROM seller_agreement_acceptance_history ac WHERE ac.seller_id=s.id AND ac.commission_setting_version_id=?)`;
// Mapped products keep an old quantity on the product row. Use the same
// current offer stock as the catalogue for both review and commit.
const listingsSql = (db: D1Database) =>
  `SELECT p.id,p.name_en AS name,p.price_paisa AS price,${publicCatalogueInventory(db).stock('p')} AS stock,
    p.updated_at AS updated,p.status,COALESCE(h.current_publication_id,'') AS version
 FROM products p LEFT JOIN product_publication_heads h ON h.product_id=p.id
 WHERE p.seller_id=? AND p.status IN ('published','approved') AND NOT EXISTS(SELECT 1 FROM product_deletions d WHERE d.product_id=p.id)`;
const reviewLimit = 200;
type Listing = {
  id: string;
  name: string;
  price: number;
  stock: number;
  updated: number;
  version: string;
  status: string;
};
type Prior = {
  version: number;
  model: string | null;
  issuer: string | null;
  oldMerchant: string | null;
  previousPayee: string | null;
  intakeVersion: number;
};
export type Agreement = Pick<
  RegisteredSellerTerms,
  'context' | 'agreementVersion' | 'document' | 'basisPoints' | 'versionId'
> & { acceptedAt: number; acceptedBy: string };
export async function conversionChecks(
  db: D1Database,
  sellerId: string,
  now: number,
  business?: CheckedBusiness,
) {
  const [assessment, terms, listing] = await Promise.all([
    assessUpgrade(db, sellerId, now, true, business),
    getRegisteredSellerTerms(db, now),
    db
      .prepare(`${listingsSql(db)} ORDER BY p.id LIMIT ${reviewLimit + 1}`)
      .bind(sellerId)
      .all<Listing>(),
  ]);
  if (!assessment)
    throw new UpgradeConflict(
      'Staff must check the current identity and bank records.',
    );
  const prior = await db
    .prepare(protectedSeller)
    .bind(sellerId, terms.versionId)
    .first<Prior>();
  const issues = [...assessment.report.issues];
  // Match the two unique profile constraints before offering any fee details.
  const unused = `NOT EXISTS(SELECT 1 FROM seller_profiles WHERE id<>? AND
    (tax_registration_number=? OR (registration_authority=? AND registration_number=?)))`;
  const checks = business
    ? [
        sellerId,
        business.details.taxRegistrationNumber,
        business.details.registrationAuthority,
        business.details.registrationNumber,
      ]
    : [];
  if (
    business &&
    !(await db
      .prepare('SELECT 1 WHERE ' + unused)
      .bind(...checks)
      .first())
  )
    issues.push(
      'Ask support to check the business registration and PAN before you submit or pay.',
    );

  if (!prior)
    issues.push(
      'Staff must check registration, previous requests, any practice history and unfinished bank or recovery work.',
    );
  if (assessment.report.impact.sampleLines)
    issues.push('Finance must separate practice orders from live records.');
  if (!terms.versionId)
    issues.push(
      'Super Admin must publish the current seller commission terms.',
    );
  if (listing.results.length > reviewLimit)
    issues.push(
      'This review covers up to 200 approved or published listings. Contact support for a larger review. Your stock stays in place.',
    );
  else if (listing.results.length !== assessment.report.impact.listings)
    issues.push(
      'Listings changed during the check. Reload this page and review them again.',
    );
  const fingerprint = await liveDigest({
    base: assessment.report.fingerprint,
    terms: terms.context,
    prior,
    listings: listing.results,
  });
  const { legalName, taxMode, beneficiaryId } = assessment.identity;
  const { context, agreementVersion, document, basisPoints, versionId } = terms;
  const agreement = {
    context,
    agreementVersion,
    document,
    basisPoints,
    versionId,
  };
  const clock = checkoutCommitClock(db);
  const guards = () => {
    if (!prior || issues.length)
      throw new UpgradeConflict(issues[0] ?? 'Check your shop first.');
    return [
      ...assessment.guards(),
      ...(business ? offerGuard(db, unused, checks) : []),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM (${protectedSeller}) checked WHERE checked.version=? AND checked.intakeVersion=?)`,
        [sellerId, versionId, prior.version, prior.intakeVersion],
      ),
      ...offerGuard(
        db,
        `(SELECT id FROM business_setting_versions WHERE setting_key='independent_seller_commission_bps' AND status='published'
       AND effective_from<=${clock} AND (effective_until IS NULL OR effective_until>${clock}) ORDER BY effective_from DESC,version DESC LIMIT 1)=?`,
        [versionId],
      ),
      ...listingGuards(db, sellerId, listing.results),
    ];
  };
  async function activate(
    owner: string,
    reviewer: string,
    accepted: Agreement,
    now: number,
    request: string,
  ) {
    if (
      !prior ||
      accepted.context !== context ||
      accepted.acceptedBy !== owner ||
      accepted.acceptedAt > now ||
      reviewer === owner ||
      !beneficiaryId
    )
      throw new UpgradeConflict(
        'The owner must personally accept current terms and keep the same verified bank account.',
      );
    const receipt = 'conversion:' + request;
    // The personal agreement is recorded only when the approved role is granted.
    // The acceptance time is the owner's original submission, never the staff decision.
    const consent = await prepareSellerCommissionAcceptance(db, {
      mode: 'approved_seller',
      sellerId,
      actorId: owner,
      requestId: receipt,
      context,
      now: accepted.acceptedAt,
      language: 'en',
    });
    const activated = business
      ? await activateBusiness(db, {
          sellerId,
          owner,
          reviewer,
          now,
          receipt,
          identityRevision: assessment!.identityRevision,
          intakeVersion: prior.intakeVersion,
          beneficiaryId,
          context,
          business,
        })
      : null;
    return [
      ...(activated?.statements ?? []),
      db
        .prepare(`UPDATE seller_profiles SET status='approved',approved_at=?,reviewed_by=?,seller_agreement_version=?,
       seller_agreement_accepted_at=?,settlement_terms_reference=?,updated_at=? WHERE id=? AND user_id=?`)
        .bind(
          now,
          reviewer,
          agreementVersion,
          accepted.acceptedAt,
          'registered-seller-agreement:' + context,
          now,
          sellerId,
          owner,
        ),
      db
        .prepare(`UPDATE seller_participation_profiles SET participation_route='registered_seller',tax_status=?,commercial_model=NULL,
       invoice_issuer_reference=NULL,legal_seller_reference=NULL,payout_beneficiary_reference=NULL,version=version+1,updated_at=?
       WHERE seller_id=? AND participation_route='managed_maker' AND application_stage='active' AND version=?`)
        .bind(
          taxMode === 'PAN' ? 'business_pan_only' : 'vat_registered',
          now,
          sellerId,
          prior.version,
        ),
      db
        .prepare(
          "INSERT OR IGNORE INTO user_roles(user_id,role,assigned_by,assigned_at) VALUES(?,'seller',?,?)",
        )
        .bind(owner, reviewer, now),
      ...consent.statements,
      ...payoutRegistrationGuards(
        db,
        sellerId,
        'registered',
        activated?.destination ?? 'BENEFICIARY:' + beneficiaryId,
      ),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM seller_participation_profiles p JOIN seller_agreement_acceptance_history a ON a.seller_id=p.seller_id
       WHERE p.seller_id=? AND p.participation_route='registered_seller' AND a.acceptance_request_id=? AND a.accepted_by=? AND a.simulation_label IS NULL)`,
        [sellerId, receipt, owner],
      ),
    ];
  }
  return {
    issues,
    fingerprint,
    agreement,
    prior,
    listings: listing.results,
    legalName,
    taxMode,
    authority: assessment.report.authority,
    businessSource: assessment.businessSource,
    needsIdentity: assessment.needsIdentity,
    eligible: assessment.eligible,
    reviewableOwner: assessment.reviewableOwner,
    evidenceGuards: () => [
      ...assessment.evidenceGuards(),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM (${protectedSeller}) checked WHERE checked.version=? AND checked.intakeVersion=?)`,
        [sellerId, versionId, prior?.version ?? -1, prior?.intakeVersion ?? -1],
      ),
    ],
    guards,
    activate,
  };
}

// Each 12-row guard binds 84 listing values, the seller and a guard ID.
// The separate impact guard fixes the total, so a missing or new row cannot
// slip between the reviewed set and the final batch.
function listingGuards(db: D1Database, sellerId: string, items: Listing[]) {
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < items.length; start += 12) {
    const batch = items.slice(start, start + 12);
    const exact =
      '(HEX(item.id)=HEX(?) AND HEX(item.name)=HEX(?) AND item.price=? AND item.stock=? AND item.updated=? AND HEX(item.status)=HEX(?) AND HEX(item.version)=HEX(?))';
    statements.push(
      ...offerGuard(
        db,
        `(SELECT COUNT(*) FROM (${listingsSql(db)}) item WHERE ${batch.map(() => exact).join(' OR ')})=${batch.length}`,
        [
          sellerId,
          ...batch.flatMap((p) => [
            p.id,
            p.name,
            p.price,
            p.stock,
            p.updated,
            p.status,
            p.version,
          ]),
        ],
      ),
    );
  }
  return statements;
}
