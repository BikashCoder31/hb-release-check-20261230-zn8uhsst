import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { offerGuard } from '../products/offer-support';
import { catalogueClock } from '../products/catalogue-clock';
import { noProtectedHoldSql } from '../sellers/protected-change-policy';
import { liveDigest } from './live-activation-support';
import type { CheckedBusiness } from './conversion-evidence';

// The source of each check is also the predicate used when saving the report.
// This checks a shop without changing its current identity, payee or listings.
function evidenceSql(db: D1Database, clock: string) {
  const json =
    (db as D1Database & { dialect?: string }).dialect === 'mariadb'
      ? 'JSON_VALUE'
      : 'json_extract';
  const proof = (kind: string) => `COALESCE((SELECT d.id FROM seller_documents d
    WHERE d.seller_id=s.id AND d.kind='${kind}' AND d.status='verified'
      AND d.reviewed_by IS NOT NULL AND d.reviewed_by<>s.user_id
      AND d.reviewed_at BETWEEN d.uploaded_at AND ${clock}
      AND (d.valid_until IS NULL OR d.valid_until>${clock})
      AND instr(d.object_key,?)=1 AND instr(d.object_key,?)=0
      AND NOT EXISTS(SELECT 1 FROM seller_documents newer
        WHERE newer.seller_id=d.seller_id AND newer.kind=d.kind AND instr(newer.object_key,?)=0
        AND (newer.uploaded_at>d.uploaded_at OR (newer.uploaded_at=d.uploaded_at AND newer.id>d.id)))
    ),'')`;
  return `SELECT s.user_id AS ownerId,s.legal_name AS legalName,s.representative_name AS representative,
    s.applicant_type AS applicant,s.registration_authority AS office,s.registration_number AS registration,
    s.tax_mode AS taxMode,s.tax_registration_number AS taxNumber,
    rev.identity_revision AS identityRevision,rev.bank_revision AS bankRevision,
    (SELECT COUNT(*) FROM seller_documents d WHERE d.seller_id=s.id AND d.kind='representative_identity') AS idFiles,
    ${proof('representative_identity')} AS identityProof,
    ${proof('business_registration')} AS registrationProof,
    ${proof('pan_certificate')} AS panProof,
    COALESCE(${json}(intake.documents_json,'$.panCertificate.id'),'') AS businessPan,
    ${proof('vat_certificate')} AS vatProof,
    ${proof('bank_verification')} AS bankProof,
    COALESCE(b.id,'') AS beneficiary,COALESCE(b.document_id,'') AS bankDocument,
    COALESCE(b.ownership_basis,'') AS basis,
    CASE WHEN ${noProtectedHoldSql('s.id', 'new_orders')} AND ${noProtectedHoldSql('s.id', 'payouts')}
       THEN 1 ELSE 0 END AS unrestricted
    FROM seller_profiles s JOIN seller_protected_revisions rev ON rev.seller_id=s.id
    LEFT JOIN seller_registration_intakes intake ON intake.seller_id=s.id AND intake.user_id=s.user_id AND intake.review_ready=1
    LEFT JOIN seller_beneficiary_versions b ON b.seller_id=s.id AND b.id=substr(s.payout_account_reference,13)
      AND substr(s.payout_account_reference,1,12)='BENEFICIARY:' AND b.identity_revision=rev.identity_revision
      AND b.verified_by IS NOT NULL AND b.verified_by<>s.user_id AND b.verified_at<=${clock}
    WHERE s.id=?`;
}

// A basket can contain both older products and selected offers. Count both
// in the readiness report and again in the activation transaction.
const cartLines = (table: 'cart_items' | 'cart_offer_lines', clock: string) =>
  `(SELECT COUNT(*) FROM ${table} c JOIN products p ON p.id=c.product_id JOIN carts basket ON basket.id=c.cart_id
    WHERE p.seller_id=s.id AND (basket.expires_at IS NULL OR basket.expires_at>${clock}))`;

// Only seller-level counts leave this query. No cart, buyer, invoice, account or
// private proof values are returned to the browser or written into the report.
const impactSql = (clock: string) => `SELECT
 (SELECT COUNT(*) FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.seller_id=s.id
   AND (i.fulfillment_status NOT IN ('delivered','cancelled','returned','refunded')
     OR o.status NOT IN ('delivered','cancelled','returned','refunded')
     OR (o.status<>'cancelled' AND o.payment_status NOT IN ('paid','part_refunded','refunded')))) AS openOrders,
 (SELECT COUNT(*) FROM order_items i LEFT JOIN managed_commercial_snapshots m
    ON m.order_item_id=i.id AND m.seller_id=i.seller_id WHERE i.seller_id=s.id AND
    (m.id IS NULL OR trim(m.invoice_issuer_reference)='' OR trim(m.legal_seller_reference)=''
      OR trim(m.payout_beneficiary_reference)='' OR trim(m.agreement_version)=''
      OR (m.record_kind='live' AND m.simulation_label IS NOT NULL)
      OR (m.record_kind<>'live' AND m.simulation_label IS NULL))) AS missingHistory,
 (SELECT COUNT(*) FROM managed_commercial_snapshots m WHERE m.seller_id=s.id AND m.record_kind='live') AS liveLines,
 (SELECT COUNT(*) FROM managed_commercial_snapshots m WHERE m.seller_id=s.id AND m.record_kind<>'live') AS sampleLines,
 (SELECT COUNT(*) FROM managed_commercial_snapshots m LEFT JOIN managed_entitlements e
   ON e.snapshot_id=m.id AND e.seller_id=m.seller_id WHERE m.seller_id=s.id
   AND m.commercial_model='managed_sale_linked_percentage_v1' AND
   (e.id IS NULL OR e.status NOT IN ('paid','reversed') OR e.dispute_hold_reason IS NOT NULL
     OR COALESCE((SELECT SUM(amount_paisa) FROM managed_settlement_entries x WHERE x.entitlement_id=e.id),0)<>0)) AS earnings,
 (SELECT COUNT(*) FROM managed_payouts p WHERE p.seller_id=s.id AND p.status NOT IN ('paid','rejected','reversed')) AS payouts,
 (SELECT COUNT(*) FROM managed_supply_records r LEFT JOIN managed_supplier_obligations o ON o.id=r.id
   WHERE r.seller_id=s.id AND (r.status='proposed' OR (r.status='accepted' AND
    (o.id IS NULL OR o.original_amount_paisa<>COALESCE((SELECT SUM(a.amount_paisa) FROM managed_supplier_adjustments a WHERE a.obligation_id=o.id),0)
     +COALESCE((SELECT SUM(p.amount_paisa) FROM managed_supplier_payments p WHERE p.obligation_id=o.id AND p.status='paid'),0)
     OR EXISTS(SELECT 1 FROM managed_supplier_payments p WHERE p.obligation_id=o.id AND p.status NOT IN ('paid','cancelled')))))) AS supplies,
 (SELECT COUNT(*) FROM order_items i WHERE i.seller_id=s.id AND (
    EXISTS(SELECT 1 FROM return_requests r WHERE r.order_item_id=i.id AND r.status NOT IN ('rejected','resolved'))
    OR EXISTS(SELECT 1 FROM refunds f LEFT JOIN return_requests r ON r.id=f.return_request_id
      WHERE f.order_id=i.order_id AND (r.id IS NULL OR r.order_item_id=i.id)
      AND (f.status NOT IN ('paid','cancelled','rejected') OR (f.status='paid' AND f.commission_base_refunded_paisa>0 AND r.id IS NULL)))
    OR EXISTS(SELECT 1 FROM complaints c WHERE c.status NOT IN ('resolved','closed')
      AND (c.order_item_id=i.id OR (c.order_item_id IS NULL AND c.order_id=i.order_id AND (c.seller_id IS NULL OR c.seller_id=s.id)))))) AS casesOpen,
 (SELECT COUNT(*) FROM products p WHERE p.seller_id=s.id AND p.status IN ('approved','published')
   AND NOT EXISTS(SELECT 1 FROM product_deletions d WHERE d.product_id=p.id)) AS listings,
 ${cartLines('cart_items', clock)} + ${cartLines('cart_offer_lines', clock)} AS cartLines
 FROM seller_profiles s WHERE s.id=?`;

type Evidence = {
  ownerId: string;
  legalName: string;
  representative: string;
  applicant: string;
  office: string;
  registration: string;
  taxMode: string;
  taxNumber: string;
  identityRevision: number;
  bankRevision: number;
  identityProof: string;
  idFiles: number;
  registrationProof: string;
  panProof: string;
  businessPan: string;
  vatProof: string;
  bankProof: string;
  beneficiary: string;
  bankDocument: string;
  basis: string;
  unrestricted: number;
};
type Impact = Record<
  | 'openOrders'
  | 'missingHistory'
  | 'liveLines'
  | 'sampleLines'
  | 'earnings'
  | 'payouts'
  | 'supplies'
  | 'casesOpen'
  | 'listings'
  | 'cartLines',
  number
>;

export async function assessUpgrade(
  db: D1Database,
  sellerId: string,
  now: number,
  reviewListings = false,
  business?: CheckedBusiness,
) {
  if (!Number.isSafeInteger(now) || now < 0)
    throw new RangeError('Check the review time.');
  const prefix = 'private/seller-documents/' + sellerId + '/';
  const values = [
    ...Array(5)
      .fill([prefix, prefix + 'transition-', prefix + 'transition-'])
      .flat(),
    sellerId,
  ];
  const [saved, impact] = await Promise.all([
    db
      .prepare(evidenceSql(db, catalogueClock(now)))
      .bind(...values)
      .first<Evidence>(),
    db
      .prepare(impactSql(catalogueClock(now)))
      .bind(sellerId)
      .first<Impact>(),
  ]);
  if (!saved || !impact) return null;
  const issues: string[] = [];
  const proof = { ...saved };
  const needsIdentity = !saved.idFiles;
  const businessSource = await liveDigest(saved);
  const eligible =
    saved.taxMode === 'NONE' &&
    !saved.office &&
    !saved.registration &&
    !saved.taxNumber &&
    !saved.businessPan;
  // Pending evidence can never stand in for a review, or change the facts that
  // the transaction must still match on the existing maker account.
  if (business) {
    const { details, record } = business;
    const ref = (field: string) =>
      record.files.find((f) => f.field === field)?.id ?? '';
    if (
      !eligible ||
      businessSource !== record.source ||
      record.stage !== 'verified' ||
      !record.reviewedBy ||
      record.reviewedBy === saved.ownerId ||
      !record.reviewedAt ||
      record.reviewedAt > now ||
      record.reviewedAt < record.submittedAt
    )
      issues.push(
        'The maker or bank details changed. Send the business files for a fresh check.',
      );
    else {
      proof.office = details.registrationAuthority;
      proof.registration = details.registrationNumber;
      proof.taxNumber = details.taxRegistrationNumber;
      proof.taxMode = details.taxMode;
      proof.panProof = proof.businessPan = ref('panCertificate');
      proof.registrationProof = ref('businessRegistration');
      proof.vatProof = ref('vatCertificate');
      if (needsIdentity) proof.identityProof = ref('representativeIdentity');
    }
  }
  if (!proof.identityProof || !proof.legalName.trim())
    issues.push(
      'The maker needs a current ID. A different person must check it.',
    );
  if (
    !proof.registrationProof ||
    !proof.registration.trim() ||
    !proof.office.trim()
  )
    issues.push(
      'The maker needs business registration. Staff must check the certificate, office and number.',
    );
  if (
    !proof.panProof ||
    proof.panProof !== proof.businessPan ||
    !['PAN', 'VAT', 'BOTH'].includes(proof.taxMode) ||
    !/^\d{9}$/.test(proof.taxNumber)
  )
    issues.push(
      'Staff must match a business PAN to the registered business. A personal PAN alone cannot be used.',
    );
  if (['VAT', 'BOTH'].includes(proof.taxMode) && !proof.vatProof)
    issues.push('Staff must check the VAT certificate for this business.');
  if (
    !proof.beneficiary ||
    !proof.bankProof ||
    proof.bankDocument !== proof.bankProof
  )
    issues.push(
      'The maker and bank reviewer need to confirm the receiving account for the current identity.',
    );
  if (!proof.unrestricted)
    issues.push('Staff must resolve the hold on orders or payouts.');
  if (impact.missingHistory)
    issues.push(
      'Finance must check the missing order, issuer or payee records.',
    );
  if (impact.openOrders)
    issues.push('The shop and staff must finish open orders and payments.');
  if (impact.casesOpen)
    issues.push('Support must settle open returns, complaints or refunds.');
  if (impact.earnings || impact.payouts || impact.supplies)
    issues.push(
      'Finance must check unpaid earnings, transfers and supply agreements under their original terms.',
    );
  if (impact.listings && !reviewListings)
    issues.push(
      'Staff must check the issuer and tax on affected listings before a switch.',
    );
  if (impact.cartLines)
    issues.push(
      'Checkout must recheck affected carts before a switch. Customers keep their items.',
    );
  const authority = proof.applicant === 'company' ? 'business' : 'owner';
  if (
    !proof.registrationProof ||
    !proof.identityProof ||
    (authority === 'business'
      ? !proof.representative.trim() || proof.basis !== 'same_legal_entity'
      : proof.basis !== 'same_person')
  )
    issues.push(
      'An independent reviewer needs proof that the owner or named representative can act for this business.',
    );
  // Preserve the fingerprint of requests made before business uploads were
  // available. A count of optional ID files is relevant only to the new path.
  const { idFiles: _idFiles, ...previousProof } = proof;
  const fingerprint = await liveDigest(
    business
      ? { proof, impact, record: business.record, businessSource }
      : { proof: previousProof, impact },
  );
  function unchanged(sql: string, args: unknown[], row: Evidence | Impact) {
    const columns = Object.keys(row)
      .map((key) => 'current_check.' + key + '=?')
      .join(' AND ');
    return offerGuard(
      db,
      `EXISTS(SELECT 1 FROM (${sql}) current_check WHERE ${columns})`,
      [...args, ...Object.values(row)],
    );
  }
  return {
    ownerId: proof.ownerId,
    businessSource,
    reviewableOwner: !!(
      saved.unrestricted &&
      saved.legalName.trim() &&
      (needsIdentity || saved.identityProof) &&
      saved.beneficiary &&
      saved.bankProof &&
      saved.bankDocument === saved.bankProof &&
      (saved.applicant === 'company'
        ? saved.representative.trim() && saved.basis === 'same_legal_entity'
        : saved.applicant === 'individual' && saved.basis === 'same_person')
    ),
    eligible,
    needsIdentity,
    identityRevision: saved.identityRevision,
    evidenceGuards: () =>
      unchanged(evidenceSql(db, checkoutCommitClock(db)), values, saved),
    identity: {
      legalName: proof.legalName,
      taxMode: proof.taxMode,
      beneficiaryId: proof.beneficiary,
    },
    report: { issues, impact, fingerprint, authority },
    guards: () => [
      ...unchanged(evidenceSql(db, checkoutCommitClock(db)), values, saved),
      ...unchanged(impactSql(checkoutCommitClock(db)), [sellerId], impact),
    ],
  };
}
export type UpgradeReport = NonNullable<
  Awaited<ReturnType<typeof assessUpgrade>>
>['report'];
