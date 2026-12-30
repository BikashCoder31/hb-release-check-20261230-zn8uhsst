import { readControl } from '@/lib/control-centre/access';
import { paymentGuard } from '../payments/manual-receipts';
import { publicCatalogueInventory } from '../products/public-catalogue-query';
import { publicProductEligibility } from '../products/eligibility';
import { productAvailabilitySql } from '../products/availability-state';
import { activateManagedMakerLive } from './live-activation';
import {
  liveDigest,
  managedLiveAuthority,
  ManagedLiveError,
} from './live-activation-support';
import { evaluateManagedLiveEligibility } from './live-readiness';
import { applyCompany } from './live-company-review';
import {
  decisionGuards,
  firstOpeningDecision,
  firstOpeningDigest,
  noEarlierDecision,
  parseFirstOpeningConsent,
} from './first-opening';

type Publication = { actorId: string; requestId: string };

// This is an extra condition on both existing decisions. A different product,
// private edit, unconfirmed count or paused listing cannot open the shop.
function readyListing(
  db: D1Database,
  productId: string,
  versionId: string | null,
  publication: Publication,
) {
  const inventory = publicCatalogueInventory(db);
  const version =
    versionId === null
      ? 'NOT EXISTS(SELECT 1 FROM product_publication_links WHERE product_id=p.id)'
      : `${inventory.mapped('p')} AND EXISTS(
      SELECT 1 FROM product_publication_heads h
      JOIN product_publication_decisions d ON d.id=h.current_publication_id AND d.version_id=h.current_version_id
      WHERE h.product_id=p.id AND h.current_version_id=? AND d.actor_id=p.reviewed_by
      AND d.ordering_facts_ready=1 AND d.action IN ('approve_and_publish','publish_approved'))`;
  const sql = `FROM products p JOIN categories c ON c.id=p.category_id
    WHERE p.id=? AND p.reviewed_by=? AND p.review_request_id=? AND p.status='published'
    AND p.price_paisa>0 AND c.is_active=1 AND ${version}
    AND NOT EXISTS(SELECT 1 FROM product_deletions WHERE product_id=p.id)
    AND ${productAvailabilitySql('p', true)} AND (${inventory.stock('p')})>0`;
  const values = [
    productId,
    publication.actorId,
    publication.requestId,
    ...(versionId === null ? [] : [versionId]),
  ];
  return { sql, values };
}

// Publication is already committed. Use the normal authority, evidence,
// audit and notification paths. A stopped opening must not roll back the
// independent product decision or ask the reviewer to publish it again.
export async function openAfterPublication(
  db: D1Database,
  bucket: R2Bucket,
  publication: Publication,
  productId: string,
  versionId: string | null,
) {
  try {
    const { actorId } = publication;
    const item = readyListing(db, productId, versionId, publication);
    const shop = await db
      .prepare(`SELECT p.seller_id AS sellerId ${item.sql} AND EXISTS (
      SELECT 1 FROM seller_participation_profiles participant WHERE participant.seller_id=p.seller_id
      AND participant.participation_route='managed_maker' AND participant.application_stage='approved_for_activation')`)
      .bind(...item.values)
      .first<{ sellerId: string }>();
    if (!shop) return;
    const { sellerId } = shop;
    const control = await readControl(db, 'opening', sellerId);
    if (!control.enabled) return;
    const approval = await firstOpeningDecision(db, sellerId);
    if (!approval?.id || !approval.reviewer || !approval.details) return;
    const { id, ownerId, reviewer, details } = approval;
    const saved = JSON.parse(details).firstOpening;
    if (!saved) return;
    const consent = parseFirstOpeningConsent(saved);
    const now = Date.now();
    const originalAuthority = await managedLiveAuthority(
      db,
      reviewer,
      sellerId,
    );
    await managedLiveAuthority(db, actorId, sellerId);
    const current = await evaluateManagedLiveEligibility(
      db,
      sellerId,
      now,
      productId,
    );
    if (
      current.scope.ownerId !== ownerId ||
      current.clearance ||
      current.decision ||
      current.blockers.some((b) => b.id !== 'external_clearance') ||
      consent.scopeDigest !== (await firstOpeningDigest(current.scope))
    )
      return;
    const exact = `EXISTS(SELECT 1 ${item.sql} AND p.seller_id=?)`;
    const params = [...item.values, sellerId];
    const prior = [sellerId, sellerId];
    if (
      !(await db
        .prepare('SELECT 1 WHERE ' + noEarlierDecision)
        .bind(...prior)
        .first())
    )
      return;
    const checks = () => [
      ...control.guards(),
      ...decisionGuards(db, sellerId, { id, ownerId, reviewer, details }),
      ...paymentGuard(db, exact, params),
    ];
    const key = await liveDigest([
      id,
      sellerId,
      consent.approvalId,
      actorId,
      productId,
      versionId,
      publication.requestId,
    ]);
    const clearance = await applyCompany(
      db,
      bucket,
      {
        actorId,
        now,
        requestId: 'first-review-' + key,
        expectedRevision: null,
      },
      sellerId,
      {
        approvalId: consent.approvalId,
        scopeDigest: current.scope.materialScopeDigest,
        supplierRegistrationTaxAssessmentConfirmed:
          consent.supplierRegistrationTaxAssessmentConfirmed,
        ownershipConfirmed: consent.ownershipConfirmed,
        payoutBeneficiaryConfirmed: consent.payoutBeneficiaryConfirmed,
        reason:
          'Individual maker under the approved 12% and 88% terms. The seller review confirmed eligibility, ownership, risk and who earns the share. Terms kept in ' +
          consent.termsLocation +
          '. Product price checked at publication. Seller review ' +
          id +
          '.',
      },
      [
        ...originalAuthority,
        ...checks(),
        ...paymentGuard(db, noEarlierDecision, prior),
      ],
    );
    const checkedAt = Date.now();
    const ready = await evaluateManagedLiveEligibility(
      db,
      sellerId,
      checkedAt,
      productId,
    );
    if (
      !ready.readyForActivation ||
      ready.decision ||
      ready.clearance?.id !== clearance.id ||
      ready.clearance.companyApprovalId !== consent.approvalId ||
      consent.scopeDigest !== (await firstOpeningDigest(ready.scope))
    )
      return;

    await activateManagedMakerLive(
      db,
      {
        actorId,
        now: checkedAt,
        requestId: 'first-open-' + key,
        expectedRevision: String(ready.scope.seller.participationVersion),
      },
      {
        sellerId,
        clearanceId: clearance.id,
        readinessDigest: ready.sourceDigest,
        reason:
          'Automatic opening after the seller and first available product were approved. Product ' +
          productId +
          '. Seller review ' +
          id +
          '.',
      },
      {
        productId,
        before: [
          ...(await managedLiveAuthority(db, reviewer, sellerId)),
          ...checks(),
        ],
        // Evaluate the actual storefront rule in the activation transaction.
        // If the item could not be ordered, the whole switch rolls back.
        after: paymentGuard(
          db,
          `EXISTS (SELECT 1 FROM products p WHERE p.id=? AND p.seller_id=? AND ${publicProductEligibility('p', checkedAt)})`,
          [productId, sellerId],
        ),
      },
    );
  } catch (error) {
    // No private review details or storage paths in logs. The product review
    // refreshes the shop status and links to the existing manual recovery.
    console.warn('First-product opening needs a shop check.', {
      productId,
      status: error instanceof ManagedLiveError ? error.status : 503,
    });
  }
}
