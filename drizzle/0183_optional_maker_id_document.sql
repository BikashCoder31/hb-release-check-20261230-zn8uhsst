-- Pause writers and apply this file in one transaction. Native D1 does not
-- support ALTER COLUMN DROP NOT NULL. Recreate the original name in place
-- so referencing triggers and foreign keys continue to point at it.
PRAGMA defer_foreign_keys=ON;
--> statement-breakpoint
CREATE TABLE managed_maker_application_details_0183 AS
  SELECT rowid AS retained_rowid, id, seller_id, government_id_type, government_id_description, personal_pan, identity_document_id,
    agreement_version, agreement_accepted_at, agreement_accepted_by, agreement_snapshot_json, created_at,
    agreement_language, agreement_form_version_id
  FROM managed_maker_application_details;
--> statement-breakpoint
DROP TABLE managed_maker_application_details;
--> statement-breakpoint
CREATE TABLE managed_maker_application_details (
  id TEXT PRIMARY KEY NOT NULL,
  seller_id TEXT NOT NULL REFERENCES seller_profiles(id),
  government_id_type TEXT NOT NULL CHECK (government_id_type IN ('citizenship','national_id','passport','driving_licence','voter_id','other_government_id')),
  government_id_description TEXT NOT NULL DEFAULT '',
  personal_pan TEXT CHECK (personal_pan IS NULL OR (length(personal_pan)=9 AND personal_pan NOT GLOB '*[^0-9]*')),
  identity_document_id TEXT REFERENCES seller_documents(id),
  agreement_version TEXT NOT NULL,
  agreement_accepted_at INTEGER NOT NULL CHECK (agreement_accepted_at > 0),
  agreement_accepted_by TEXT NOT NULL REFERENCES users(id),
  agreement_snapshot_json TEXT NOT NULL CHECK (json_valid(agreement_snapshot_json)),
  created_at INTEGER NOT NULL,
  agreement_language TEXT CHECK(agreement_language IS NULL OR agreement_language IN ('en','ne')),
  agreement_form_version_id TEXT REFERENCES form_config_versions(id)
);
--> statement-breakpoint
INSERT INTO managed_maker_application_details(rowid, id, seller_id, government_id_type, government_id_description, personal_pan, identity_document_id,
    agreement_version, agreement_accepted_at, agreement_accepted_by, agreement_snapshot_json, created_at,
    agreement_language, agreement_form_version_id)
  SELECT retained_rowid, id, seller_id, government_id_type, government_id_description, personal_pan, identity_document_id,
    agreement_version, agreement_accepted_at, agreement_accepted_by, agreement_snapshot_json, created_at,
    agreement_language, agreement_form_version_id
  FROM managed_maker_application_details_0183;
--> statement-breakpoint
-- An unexpected difference must roll the transaction back before the copy is released.
INSERT INTO operation_transaction_guards(id,valid)
  SELECT '0183-maker-identity-copy',0 WHERE
    (SELECT count(*) FROM managed_maker_application_details)<>(SELECT count(*) FROM managed_maker_application_details_0183)
    OR EXISTS (SELECT * FROM managed_maker_application_details_0183 EXCEPT SELECT rowid,* FROM managed_maker_application_details);
--> statement-breakpoint
DROP TABLE managed_maker_application_details_0183;
--> statement-breakpoint
CREATE INDEX managed_maker_details_seller ON managed_maker_application_details(seller_id, created_at);
--> statement-breakpoint
CREATE TRIGGER managed_maker_details_no_update BEFORE UPDATE ON managed_maker_application_details
BEGIN SELECT RAISE(ABORT,'Managed Maker agreement evidence is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER managed_maker_details_no_delete BEFORE DELETE ON managed_maker_application_details
BEGIN SELECT RAISE(ABORT,'Managed Maker agreement evidence is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER seller_identity_facts_revision_changed AFTER INSERT ON managed_maker_application_details
WHEN EXISTS(SELECT 1 FROM managed_maker_application_details previous WHERE previous.seller_id=NEW.seller_id AND previous.id<>NEW.id
 AND previous.id=(SELECT id FROM managed_maker_application_details WHERE seller_id=NEW.seller_id AND id<>NEW.id ORDER BY created_at DESC,id DESC LIMIT 1)
 AND (previous.government_id_type IS NOT NEW.government_id_type OR previous.government_id_description IS NOT NEW.government_id_description OR previous.personal_pan IS NOT NEW.personal_pan))
BEGIN UPDATE seller_protected_revisions SET identity_revision=identity_revision+1 WHERE seller_id=NEW.seller_id; END;
--> statement-breakpoint
CREATE TRIGGER managed_maker_number_required BEFORE INSERT ON managed_maker_application_details
WHEN NEW.identity_document_id IS NULL AND (
  HEX(NEW.agreement_version)<>HEX('managed-supplier-maker-2026-10-20-v2')
  OR NEW.government_id_type NOT IN ('citizenship','national_id','passport','driving_licence','voter_id','other_government_id')
  OR length(trim(NEW.government_id_description,char(9,10,11,12,13,32,160))) NOT BETWEEN
    CASE WHEN NEW.government_id_type='other_government_id' THEN 3 ELSE 1 END AND 200
)
BEGIN SELECT RAISE(ABORT,'managed_maker_id_number_required'); END;
--> statement-breakpoint
CREATE TRIGGER managed_maker_number_review_authority BEFORE INSERT ON audit_logs
WHEN (NEW.action='seller.maker_id_number.reviewed'
 OR (NEW.action='seller.application.approved_for_activation' AND json_valid(NEW.next_json)
   AND json_extract(NEW.next_json,'$.managedIdentityDetailId') IS NOT NULL))
AND NOT EXISTS (
 SELECT 1 FROM users admin_user JOIN user_roles admin_role ON admin_role.user_id=admin_user.id
 JOIN seller_profiles shop ON shop.id=NEW.subject_id
 JOIN seller_participation_profiles route ON route.seller_id=shop.id
 JOIN seller_protected_revisions rev ON rev.seller_id=shop.id
 JOIN managed_maker_application_details proof ON proof.seller_id=shop.id
 WHERE HEX(admin_user.id)=HEX(NEW.actor_id) AND HEX(admin_role.user_id)=HEX(admin_user.id)
   AND HEX(admin_user.status)=HEX('active') AND HEX(admin_role.role)=HEX('super_admin')
   AND HEX(json_extract(NEW.next_json,'$.actorRole'))=HEX('super_admin')
   AND NEW.subject_type='seller' AND shop.applicant_type='individual' AND shop.tax_mode='NONE'
   AND route.participation_route='managed_maker' AND route.application_stage IN ('approved_for_activation','active')
   AND rev.identity_revision=json_extract(NEW.next_json,'$.managedIdentityRevision')
   AND HEX(proof.id)=HEX(json_extract(NEW.next_json,'$.managedIdentityDetailId'))
   AND proof.identity_document_id IS NULL AND proof.created_at<=NEW.created_at
   AND HEX(proof.agreement_accepted_by)=HEX(shop.user_id)
   AND HEX(proof.agreement_version)=HEX('managed-supplier-maker-2026-10-20-v2')
   AND proof.id=(SELECT latest.id FROM managed_maker_application_details latest
     WHERE latest.seller_id=shop.id ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
)
BEGIN SELECT RAISE(ABORT,'managed_maker_number_review_required'); END;
--> statement-breakpoint
CREATE TRIGGER managed_maker_number_review_immutable BEFORE UPDATE ON audit_logs
WHEN (OLD.action='seller.maker_id_number.reviewed'
 OR (OLD.action='seller.application.approved_for_activation' AND json_valid(OLD.next_json)
   AND json_extract(OLD.next_json,'$.managedIdentityDetailId') IS NOT NULL))
 OR (NEW.action='seller.maker_id_number.reviewed'
 OR (NEW.action='seller.application.approved_for_activation' AND json_valid(NEW.next_json)
   AND json_extract(NEW.next_json,'$.managedIdentityDetailId') IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'managed_maker_number_review_retained'); END;
--> statement-breakpoint
CREATE TRIGGER managed_maker_number_review_retained BEFORE DELETE ON audit_logs
WHEN (OLD.action='seller.maker_id_number.reviewed'
 OR (OLD.action='seller.application.approved_for_activation' AND json_valid(OLD.next_json)
   AND json_extract(OLD.next_json,'$.managedIdentityDetailId') IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'managed_maker_number_review_retained'); END;
--> statement-breakpoint
DROP TRIGGER managed_live_clearance_original;
--> statement-breakpoint
CREATE TRIGGER managed_live_clearance_original BEFORE INSERT ON managed_live_clearances
WHEN NOT EXISTS(SELECT 1 FROM seller_profiles s JOIN seller_participation_profiles p ON p.seller_id=s.id JOIN seller_protected_revisions revision ON revision.seller_id=s.id LEFT JOIN seller_beneficiary_versions beneficiary ON beneficiary.seller_id=s.id AND s.payout_account_reference='BENEFICIARY:'||beneficiary.id LEFT JOIN seller_documents document ON document.id=beneficiary.document_id AND document.seller_id=s.id WHERE s.id=NEW.seller_id AND s.user_id=NEW.owner_id AND p.participation_route='managed_maker' AND p.application_stage IN('approved_for_activation','active') AND revision.identity_revision=json_extract(NEW.scope_json,'$.sources.identityRevision') AND revision.bank_revision=json_extract(NEW.scope_json,'$.sources.bankRevision') AND (
    (beneficiary.id=json_extract(NEW.scope_json,'$.sources.beneficiaryVersionId') AND beneficiary.identity_revision=revision.identity_revision AND (beneficiary.verified_by<>s.user_id OR (
        HEX(beneficiary.verified_by)=HEX(s.user_id) AND HEX(NEW.reviewed_by)=HEX(s.user_id)
        AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
          WHERE HEX(sa.id)=HEX(s.user_id) AND HEX(sr.user_id)=HEX(sa.id)
            AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin')))) AND document.status='verified' AND (document.valid_until IS NULL OR document.valid_until>NEW.reviewed_at))
    OR (json_extract(NEW.scope_json,'$.sources.payeeSource')='seller_identity'
       AND json_type(NEW.scope_json,'$.sources.bankReference')='null'
       AND json_type(NEW.scope_json,'$.sources.beneficiaryVersionId')='null'
       AND trim(s.legal_name)<>''
       AND HEX(json_extract(NEW.scope_json,'$.material.beneficiaryIdentity.holder'))=HEX(s.legal_name)
       AND json_extract(NEW.scope_json,'$.material.beneficiaryIdentity.ownershipBasis')=CASE WHEN s.applicant_type='company' THEN 'same_legal_entity' ELSE 'same_person' END
       AND (EXISTS (SELECT 1 FROM seller_documents proof WHERE proof.seller_id=s.id AND proof.kind='representative_identity'
           AND proof.status='verified' AND (proof.reviewed_by<>s.user_id OR (
        HEX(proof.reviewed_by)=HEX(s.user_id) AND HEX(NEW.reviewed_by)=HEX(s.user_id)
        AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
          WHERE HEX(sa.id)=HEX(s.user_id) AND HEX(sr.user_id)=HEX(sa.id)
            AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin')))) AND proof.reviewed_at<=NEW.reviewed_at
           AND (proof.valid_until IS NULL OR proof.valid_until>NEW.reviewed_at)
           AND NOT EXISTS (SELECT 1 FROM seller_documents newer WHERE newer.seller_id=s.id AND newer.kind=proof.kind
             AND newer.status='verified' AND (newer.uploaded_at>proof.uploaded_at OR (newer.uploaded_at=proof.uploaded_at AND newer.id>proof.id))))
       OR EXISTS (
         SELECT 1 FROM seller_profiles holder
         JOIN seller_participation_profiles route ON route.seller_id=holder.id
         JOIN seller_protected_revisions rev ON rev.seller_id=holder.id
         JOIN managed_maker_application_details detail ON detail.seller_id=holder.id
         JOIN audit_logs review ON review.subject_id=holder.id AND review.subject_type='seller'
         JOIN managed_maker_application_details original_id ON original_id.seller_id=holder.id
           AND HEX(original_id.id)=HEX(json_extract(review.next_json,'$.managedIdentityDetailId'))
         WHERE holder.id=NEW.seller_id AND HEX(holder.user_id)=HEX(NEW.owner_id)
           AND holder.applicant_type='individual' AND holder.tax_mode='NONE'
           AND route.participation_route='managed_maker'
           AND rev.identity_revision=json_extract(NEW.scope_json,'$.sources.identityRevision')
           AND rev.identity_revision=json_extract(review.next_json,'$.managedIdentityRevision')
           AND review.action IN ('seller.application.approved_for_activation','seller.maker_id_number.reviewed')
           AND review.created_at BETWEEN original_id.created_at AND NEW.reviewed_at
           AND review.actor_id IS NOT NULL AND HEX(json_extract(review.next_json,'$.actorRole'))=HEX('super_admin')
           AND (HEX(review.actor_id)<>HEX(holder.user_id) OR (
             HEX(NEW.reviewed_by)=HEX(holder.user_id)
             AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
               WHERE HEX(sa.id)=HEX(holder.user_id) AND HEX(sr.user_id)=HEX(sa.id)
                 AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin'))))
           AND original_id.identity_document_id IS NULL
           AND HEX(original_id.agreement_accepted_by)=HEX(holder.user_id)
           AND HEX(original_id.agreement_version)=HEX('managed-supplier-maker-2026-10-20-v2')
           AND HEX(original_id.government_id_type)=HEX(detail.government_id_type)
           AND HEX(original_id.government_id_description)=HEX(detail.government_id_description)
           AND HEX(detail.agreement_accepted_by)=HEX(holder.user_id)
           AND HEX(detail.agreement_version)=HEX(original_id.agreement_version)
           AND detail.id=(SELECT latest.id FROM managed_maker_application_details latest
             WHERE latest.seller_id=holder.id ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
           AND HEX(detail.government_id_type)=HEX(json_extract(NEW.scope_json,'$.material.identityFacts.governmentIdType'))
           AND HEX(detail.government_id_description)=HEX(json_extract(NEW.scope_json,'$.material.identityFacts.governmentIdDescription'))
       )))
  ) AND json_extract(NEW.scope_json,'$.material.sellerId')=s.id AND json_extract(NEW.scope_json,'$.material.ownerId')=s.user_id)
BEGIN SELECT RAISE(ABORT,'managed_live_current_source_required'); END;
--> statement-breakpoint
DROP TRIGGER managed_live_activation_document_representative_identity;
--> statement-breakpoint
CREATE TRIGGER managed_live_activation_document_representative_identity BEFORE INSERT ON managed_live_activation_decisions
WHEN json_extract(NEW.source_json,'$.agreementVersion')='managed-supplier-maker-2026-10-20-v2' AND NOT EXISTS(SELECT 1 FROM seller_documents proof WHERE proof.seller_id=NEW.seller_id AND proof.kind='representative_identity' AND proof.status='verified' AND proof.reviewed_by IS NOT NULL AND (proof.reviewed_by<>NEW.owner_id OR (
     HEX(proof.reviewed_by)=HEX(NEW.owner_id) AND HEX(NEW.actor_id)=HEX(NEW.owner_id)
     AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
          WHERE HEX(sa.id)=HEX(NEW.owner_id) AND HEX(sr.user_id)=HEX(sa.id)
            AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin')))) AND proof.reviewed_at IS NOT NULL AND (proof.valid_until IS NULL OR proof.valid_until>NEW.created_at) AND NOT EXISTS(SELECT 1 FROM seller_documents newer WHERE newer.seller_id=proof.seller_id AND newer.kind=proof.kind AND newer.status='verified' AND (newer.uploaded_at>proof.uploaded_at OR newer.uploaded_at=proof.uploaded_at AND newer.id>proof.id)))
AND NOT EXISTS (
  SELECT 1 FROM seller_profiles holder
  JOIN seller_participation_profiles route ON route.seller_id=holder.id
  JOIN seller_protected_revisions rev ON rev.seller_id=holder.id
  JOIN managed_maker_application_details detail ON detail.seller_id=holder.id
  JOIN audit_logs review ON review.subject_id=holder.id AND review.subject_type='seller'
  JOIN managed_maker_application_details original_id ON original_id.seller_id=holder.id
    AND HEX(original_id.id)=HEX(json_extract(review.next_json,'$.managedIdentityDetailId'))
  WHERE holder.id=NEW.seller_id AND HEX(holder.user_id)=HEX(NEW.owner_id)
    AND holder.applicant_type='individual' AND holder.tax_mode='NONE'
    AND route.participation_route='managed_maker'
    AND rev.identity_revision=json_extract(NEW.source_json,'$.sources.identityRevision')
    AND rev.identity_revision=json_extract(review.next_json,'$.managedIdentityRevision')
    AND review.action IN ('seller.application.approved_for_activation','seller.maker_id_number.reviewed')
    AND review.created_at BETWEEN original_id.created_at AND NEW.created_at
    AND review.actor_id IS NOT NULL AND HEX(json_extract(review.next_json,'$.actorRole'))=HEX('super_admin')
    AND (HEX(review.actor_id)<>HEX(holder.user_id) OR (
      HEX(NEW.actor_id)=HEX(holder.user_id)
      AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
        WHERE HEX(sa.id)=HEX(holder.user_id) AND HEX(sr.user_id)=HEX(sa.id)
          AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin'))))
    AND original_id.identity_document_id IS NULL
    AND HEX(original_id.agreement_accepted_by)=HEX(holder.user_id)
    AND HEX(original_id.agreement_version)=HEX('managed-supplier-maker-2026-10-20-v2')
    AND HEX(original_id.government_id_type)=HEX(detail.government_id_type)
    AND HEX(original_id.government_id_description)=HEX(detail.government_id_description)
    AND HEX(detail.agreement_accepted_by)=HEX(holder.user_id)
    AND HEX(detail.agreement_version)=HEX(original_id.agreement_version)
    AND detail.id=(SELECT latest.id FROM managed_maker_application_details latest
      WHERE latest.seller_id=holder.id ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
    AND EXISTS (SELECT 1 FROM managed_maker_application_details accepted
        WHERE HEX(accepted.id)=HEX(json_extract(NEW.source_json,'$.acceptedManagedDetailId'))
          AND accepted.seller_id=holder.id AND HEX(accepted.agreement_accepted_by)=HEX(holder.user_id)
          AND HEX(accepted.government_id_type)=HEX(detail.government_id_type)
          AND HEX(accepted.government_id_description)=HEX(detail.government_id_description)
          AND HEX(accepted.agreement_version)=HEX(detail.agreement_version))
)
BEGIN SELECT RAISE(ABORT,'managed_live_current_source_required'); END;
--> statement-breakpoint
PRAGMA foreign_key_check;
