import { offerGuard } from '../products/offer-support';
import { protectedChangeEvent } from '../sellers/protected-change-events';
import { evidenceDocument, type CheckedBusiness } from './conversion-evidence';
import { UpgradeConflict } from './upgrade-fees';

// Only run in the final activation batch, after the current maker identity,
// verified bank proof, authority, agreement and shop revision have all matched.
export async function activateBusiness(
  db: D1Database,
  input: {
    sellerId: string;
    owner: string;
    reviewer: string;
    now: number;
    receipt: string;
    identityRevision: number;
    intakeVersion: number;
    beneficiaryId: string;
    context: string;
    business: CheckedBusiness;
  },
) {
  const {
    sellerId,
    owner,
    reviewer,
    now,
    receipt,
    identityRevision,
    intakeVersion,
    beneficiaryId,
    context,
    business: { record, details },
  } = input;
  const intake = await db
    .prepare(
      'SELECT documents_json AS docs,answers_json AS answers FROM seller_registration_intakes WHERE seller_id=? AND user_id=? AND version=? AND review_ready=1',
    )
    .bind(sellerId, owner, intakeVersion)
    .first<{ docs: string; answers: string }>();
  if (
    !intake ||
    !record.reviewedAt ||
    !record.reviewedBy ||
    record.reviewedBy === owner ||
    record.stage !== 'verified'
  )
    throw new UpgradeConflict('Review the business files again.');
  const documents = JSON.parse(intake.docs);
  const answers = JSON.parse(intake.answers);
  const caseId = crypto.randomUUID();
  const operation = crypto.randomUUID();
  const newBankId = crypto.randomUUID();
  const destination = 'BENEFICIARY:' + newBankId;
  const reason =
    'Registered shop approved with the same verified account and account owner.';
  const statements: D1PreparedStatement[] = [];
  const added: Record<string, ReturnType<typeof evidenceDocument>> = {};
  for (const file of record.files) {
    const document = evidenceDocument(sellerId, file);
    added[file.field] = document;
    const eventId = crypto.randomUUID();
    statements.push(
      db
        .prepare(`INSERT INTO seller_documents(id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at,reviewed_at,reviewed_by,review_request_id)
    VALUES(?,?,?,?,?,?,?,'verified',?,?,?,?)`)
        .bind(
          file.id,
          sellerId,
          document.kind,
          document.objectKey,
          document.originalName,
          document.mimeType,
          document.sizeBytes,
          file.at,
          record.reviewedAt,
          record.reviewedBy,
          eventId,
        ),
      db
        .prepare(
          "INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,next_json,created_at) VALUES(?,?,'seller.document.verified','seller_document',?,?,?)",
        )
        .bind(
          eventId,
          record.reviewedBy,
          file.id,
          JSON.stringify({ actorRole: 'super_admin', sellerId, receipt }),
          record.reviewedAt,
        ),
    );
  }
  // Keep earlier application answers and the personal PAN document. Put the
  // business PAN first for legacy correction tools that find a field by kind.
  const merged = { ...added, ...documents, ...added };
  const updated = {
    ...answers,
    hasBusinessTaxRegistration: ['yes'],
    taxStatus: [
      details.taxMode === 'PAN' ? 'business_pan_only' : 'vat_registered',
    ],
    registrationAuthority: [details.registrationAuthority],
    registrationNumber: [details.registrationNumber],
    taxRegistrationNumber: [details.taxRegistrationNumber],
    acceptedTerms: ['yes'],
    sellerAgreementContext: [context],
  };
  statements.push(
    db
      .prepare(`INSERT INTO seller_protected_change_cases(id,seller_id,kind,classification,status,original_identity_revision,original_bank_reference,scope_json,
   requested_by,reason,requested_at,updated_at,reviewed_by,reviewed_at,review_reason,evidence_reference,operation_request_id)
   VALUES(?,?,'identity','material','verified',?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(
        caseId,
        sellerId,
        identityRevision,
        'BENEFICIARY:' + beneficiaryId,
        JSON.stringify(Object.values(added).map((d) => d.kind)),
        owner,
        'Register this shop.',
        record.submittedAt,
        now,
        reviewer,
        now,
        reason,
        receipt,
        operation,
      ),
    db
      .prepare(
        'UPDATE seller_registration_intakes SET version=version+1,documents_json=?,answers_json=?,updated_at=? WHERE seller_id=? AND user_id=? AND version=?',
      )
      .bind(
        JSON.stringify(merged),
        JSON.stringify(updated),
        now,
        sellerId,
        owner,
        intakeVersion,
      ),
    db
      .prepare(
        'UPDATE seller_profiles SET registration_authority=?,registration_number=?,tax_mode=?,tax_registration_number=? WHERE id=? AND user_id=?',
      )
      .bind(
        details.registrationAuthority,
        details.registrationNumber,
        details.taxMode,
        details.taxRegistrationNumber,
        sellerId,
        owner,
      ),
    // A tax change increments identity_revision. Follow the protected bank
    // revalidation flow: append a reviewed version, never edit a previous payee.
    db
      .prepare(`INSERT INTO seller_beneficiary_versions(id,seller_id,case_id,document_id,details_json,identity_revision,ownership_basis,verification_reference,review_reason,verified_by,verified_at)
    SELECT ?,s.id,?,b.document_id,b.details_json,v.identity_revision,b.ownership_basis,?,?,?,?
    FROM seller_profiles s JOIN seller_beneficiary_versions b ON b.seller_id=s.id AND b.id=substr(s.payout_account_reference,13)
    JOIN seller_protected_revisions v ON v.seller_id=s.id
    WHERE s.id=? AND b.id=? AND b.identity_revision=? AND v.identity_revision=b.identity_revision+1
      AND ((s.applicant_type='individual' AND b.ownership_basis='same_person') OR (s.applicant_type='company' AND b.ownership_basis='same_legal_entity'))`)
      .bind(
        newBankId,
        caseId,
        receipt,
        reason,
        reviewer,
        now,
        sellerId,
        beneficiaryId,
        identityRevision,
      ),
    db
      .prepare(
        'UPDATE seller_profiles SET payout_account_reference=? WHERE id=? AND payout_account_reference=?',
      )
      .bind(destination, sellerId, 'BENEFICIARY:' + beneficiaryId),
    protectedChangeEvent(
      db,
      { actorId: reviewer, requestId: operation, now },
      caseId,
      'bank_revalidated',
      reason,
      {
        beneficiaryVersionId: newBankId,
        identityRevision: identityRevision + 1,
        verificationReference: receipt,
        previousBeneficiaryVersionId: beneficiaryId,
      },
    ),
    ...offerGuard(
      db,
      'EXISTS(SELECT 1 FROM seller_registration_intakes WHERE seller_id=? AND user_id=? AND version=? AND review_ready=1)',
      [sellerId, owner, intakeVersion + 1],
    ),
  );
  return { destination, statements };
}
