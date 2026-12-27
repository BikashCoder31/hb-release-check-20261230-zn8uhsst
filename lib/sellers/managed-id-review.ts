import { catalogueClock } from '../products/catalogue-clock';
import { MANAGED_SUPPLIER_AGREEMENT_VERSION } from './managed-identity';

// The private agreement detail is immutable. Store its reference, never the number, in the review log.
const makerTables = `FROM seller_profiles number_owner
  JOIN seller_participation_profiles number_route ON number_route.seller_id=number_owner.id
  JOIN seller_protected_revisions number_state ON number_state.seller_id=number_owner.id
  JOIN managed_maker_application_details number_detail ON number_detail.seller_id=number_owner.id`;
const currentNumber = `(number_owner.applicant_type='individual' AND number_owner.tax_mode='NONE'
    AND number_route.participation_route='managed_maker')
    AND (HEX(number_detail.agreement_accepted_by)=HEX(number_owner.user_id)
    AND number_detail.agreement_version='${MANAGED_SUPPLIER_AGREEMENT_VERSION}')
    AND length(trim(number_detail.government_id_description)) BETWEEN
      CASE WHEN number_detail.government_id_type='other_government_id' THEN 3 ELSE 1 END AND 200
    AND number_detail.id=(SELECT newest.id FROM managed_maker_application_details newest
      WHERE newest.seller_id=number_owner.id ORDER BY newest.created_at DESC,newest.id DESC LIMIT 1)`;
const currentMakerNumber = `${makerTables} WHERE ${currentNumber}`;

// A replacement agreement or a later optional upload does not undo review of the same ID.
// A change of owner, ID type, number or protected identity revision requires a fresh review.
const reviewTables = `JOIN managed_maker_application_details original_number
      ON original_number.seller_id=number_review.subject_id
      AND HEX(original_number.id)=HEX(json_extract(number_review.next_json,'$.managedIdentityDetailId'))
    LEFT JOIN users number_admin ON number_admin.id=number_review.actor_id AND HEX(number_admin.id)=HEX(number_review.actor_id)
      AND HEX(number_admin.status)=HEX('active')
    LEFT JOIN user_roles number_role ON number_role.user_id=number_admin.id AND HEX(number_role.user_id)=HEX(number_admin.id)
      AND HEX(number_role.role)=HEX('super_admin')`;

function currentReview(clock: string) {
  return `(number_review.subject_type='seller' AND number_review.subject_id=number_owner.id
      AND number_review.action IN ('seller.application.approved_for_activation','seller.maker_id_number.reviewed')
      AND number_review.created_at BETWEEN original_number.created_at AND ${clock})
      AND (number_review.actor_id IS NOT NULL AND HEX(json_extract(number_review.next_json,'$.actorRole'))=HEX('super_admin')
      AND json_extract(number_review.next_json,'$.managedIdentityRevision')=number_state.identity_revision)
      AND (HEX(original_number.agreement_accepted_by)=HEX(number_owner.user_id)
      AND original_number.identity_document_id IS NULL
      AND original_number.agreement_version='${MANAGED_SUPPLIER_AGREEMENT_VERSION}')
      AND (HEX(original_number.government_id_type)=HEX(number_detail.government_id_type)
      AND HEX(original_number.government_id_description)=HEX(number_detail.government_id_description))
      AND (HEX(number_review.actor_id)<>HEX(number_owner.user_id) OR number_role.user_id IS NOT NULL)`;
}

function attestedNumber(clock: string) {
  return `EXISTS(SELECT 1 FROM audit_logs number_review ${reviewTables} WHERE ${currentReview(clock)})`;
}

const makerReviews = `${makerTables}
  JOIN audit_logs number_review ON number_review.subject_id=number_owner.id
  ${reviewTables}`;

// Keep the sale check in a join. Another nested EXISTS inside product eligibility
// would exceed D1's expression depth in the final stock reservation.
export function reviewedMakerSaleJoin(now: number) {
  return `LEFT JOIN (SELECT number_owner.id AS seller_id,number_detail.id AS detail_id
    ${makerReviews} WHERE (${currentNumber}) AND (${currentReview(catalogueClock(now))})
  ) reviewed_maker ON d.identity_document_id IS NULL
    AND reviewed_maker.seller_id=d.seller_id AND reviewed_maker.detail_id=d.id`;
}

export function reviewedMakerNumberSql(seller: string, clock: string) {
  if (!/^(?:\?|[a-z_]+\.[a-z_]+)$/.test(seller)) throw new Error('Invalid maker identity lookup.');
  return `EXISTS(SELECT 1 ${makerReviews}
    WHERE (${currentNumber}) AND number_owner.id=${seller} AND (${currentReview(clock)}))`;
}

export async function readMakerNumberEvidence(db: D1Database, sellerId: string, now: number) {
  return db.prepare(`SELECT number_detail.id AS detailId,number_state.identity_revision AS revision,
    number_detail.identity_document_id AS documentId,${attestedNumber(catalogueClock(now))} AS reviewed
    ${currentMakerNumber} AND number_owner.id=?`).bind(sellerId)
    .first<{ detailId: string; revision: number; documentId: string | null; reviewed: number }>();
}

// Run after the application decision in the same atomic batch. Recheck the exact displayed record.
export function makerNumberReviewGuards(db: D1Database, sellerId: string, ownerId: string, detailId: string, revision: number, now: number) {
  const id = crypto.randomUUID();
  return [
    db.prepare(`INSERT INTO operation_transaction_guards(id,valid) SELECT ?,CASE WHEN EXISTS(
      SELECT 1 ${currentMakerNumber} AND number_owner.id=? AND HEX(number_owner.user_id)=HEX(?)
        AND number_route.application_stage IN ('approved_for_activation','active')
        AND number_owner.status IN ('under_review','approved') AND number_detail.identity_document_id IS NULL
        AND HEX(number_detail.id)=HEX(?) AND number_state.identity_revision=? AND number_detail.created_at<=?
        AND NOT EXISTS(SELECT 1 FROM seller_registration_intakes number_intake
          WHERE number_intake.seller_id=number_owner.id AND number_intake.review_ready<>1)
        AND NOT ${attestedNumber(catalogueClock(now))}
    ) THEN 1 ELSE 0 END`).bind(id, sellerId, ownerId, detailId, revision, now),
    db.prepare('DELETE FROM operation_transaction_guards WHERE id=?').bind(id),
  ];
}
