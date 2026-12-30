-- Apply with writers paused after 0182. Keep every existing ID and foreign key.
ALTER TABLE managed_maker_application_details
  MODIFY COLUMN identity_document_id VARCHAR(191) NULL,
  MODIFY COLUMN government_id_type VARCHAR(32) NOT NULL CHECK (government_id_type IN ('citizenship','national_id','passport','driving_licence','voter_id','other_government_id')),
  DROP CONSTRAINT IF EXISTS hb_ck_managed_maker_application_details_dcaaedcde8,
  ADD CONSTRAINT hb_ck_managed_maker_application_details_dcaaedcde8 CHECK (HEX(government_id_type) IN ('636974697A656E73686970','6E6174696F6E616C5F6964','70617373706F7274','64726976696E675F6C6963656E6365','766F7465725F6964','6F746865725F676F7665726E6D656E745F6964'));
DELIMITER $$
CREATE OR REPLACE TRIGGER managed_maker_number_required BEFORE INSERT ON managed_maker_application_details FOR EACH ROW BEGIN
 IF NEW.identity_document_id IS NULL AND (
  HEX(NEW.agreement_version)<>HEX('managed-supplier-maker-2026-10-20-v2')
  OR NEW.government_id_type NOT IN ('citizenship','national_id','passport','driving_licence','voter_id','other_government_id')
  OR CHAR_LENGTH(REGEXP_REPLACE(NEW.government_id_description,'^[[:space:]]+|[[:space:]]+$','')) NOT BETWEEN
    CASE WHEN NEW.government_id_type='other_government_id' THEN 3 ELSE 1 END AND 200
) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_maker_id_number_required'; END IF;
END$$
CREATE OR REPLACE TRIGGER managed_maker_number_review_authority BEFORE INSERT ON audit_logs FOR EACH ROW BEGIN
 IF (NEW.action='seller.maker_id_number.reviewed'
 OR (NEW.action='seller.application.approved_for_activation' AND json_valid(NEW.next_json)
   AND JSON_UNQUOTE(JSON_EXTRACT(NEW.next_json,'$.managedIdentityDetailId')) IS NOT NULL))
AND NOT EXISTS (
 SELECT 1 FROM users admin_user JOIN user_roles admin_role ON admin_role.user_id=admin_user.id
 JOIN seller_profiles shop ON shop.id=NEW.subject_id
 JOIN seller_participation_profiles route ON route.seller_id=shop.id
 JOIN seller_protected_revisions rev ON rev.seller_id=shop.id
 JOIN managed_maker_application_details proof ON proof.seller_id=shop.id
 WHERE HEX(admin_user.id)=HEX(NEW.actor_id) AND HEX(admin_role.user_id)=HEX(admin_user.id)
   AND HEX(admin_user.status)=HEX('active') AND HEX(admin_role.role)=HEX('super_admin')
   AND HEX(JSON_UNQUOTE(JSON_EXTRACT(NEW.next_json,'$.actorRole')))=HEX('super_admin')
   AND NEW.subject_type='seller' AND shop.applicant_type='individual' AND shop.tax_mode='NONE'
   AND route.participation_route='managed_maker' AND route.application_stage IN ('approved_for_activation','active')
   AND rev.identity_revision=JSON_UNQUOTE(JSON_EXTRACT(NEW.next_json,'$.managedIdentityRevision'))
   AND HEX(proof.id)=HEX(JSON_UNQUOTE(JSON_EXTRACT(NEW.next_json,'$.managedIdentityDetailId')))
   AND proof.identity_document_id IS NULL AND proof.created_at<=NEW.created_at
   AND HEX(proof.agreement_accepted_by)=HEX(shop.user_id)
   AND HEX(proof.agreement_version)=HEX('managed-supplier-maker-2026-10-20-v2')
   AND proof.id=(SELECT latest.id FROM managed_maker_application_details latest
     WHERE latest.seller_id=shop.id ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_maker_number_review_required'; END IF;
END$$
CREATE OR REPLACE TRIGGER managed_maker_number_review_immutable BEFORE UPDATE ON audit_logs FOR EACH ROW BEGIN
 IF (OLD.action='seller.maker_id_number.reviewed'
 OR (OLD.action='seller.application.approved_for_activation' AND json_valid(OLD.next_json)
   AND JSON_UNQUOTE(JSON_EXTRACT(OLD.next_json,'$.managedIdentityDetailId')) IS NOT NULL))
 OR (NEW.action='seller.maker_id_number.reviewed'
 OR (NEW.action='seller.application.approved_for_activation' AND json_valid(NEW.next_json)
   AND JSON_UNQUOTE(JSON_EXTRACT(NEW.next_json,'$.managedIdentityDetailId')) IS NOT NULL)) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_maker_number_review_retained'; END IF;
END$$
CREATE OR REPLACE TRIGGER managed_maker_number_review_retained BEFORE DELETE ON audit_logs FOR EACH ROW BEGIN
 IF (OLD.action='seller.maker_id_number.reviewed'
 OR (OLD.action='seller.application.approved_for_activation' AND json_valid(OLD.next_json)
   AND JSON_UNQUOTE(JSON_EXTRACT(OLD.next_json,'$.managedIdentityDetailId')) IS NOT NULL)) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_maker_number_review_retained'; END IF;
END$$
CREATE OR REPLACE TRIGGER managed_live_clearance_original BEFORE INSERT ON managed_live_clearances FOR EACH ROW BEGIN
 IF NOT EXISTS(SELECT 1 FROM seller_profiles s JOIN seller_participation_profiles p ON p.seller_id=s.id JOIN seller_protected_revisions revision ON revision.seller_id=s.id LEFT JOIN seller_beneficiary_versions beneficiary ON beneficiary.seller_id=s.id AND s.payout_account_reference=CONCAT('BENEFICIARY:',beneficiary.id) LEFT JOIN seller_documents document ON document.id=beneficiary.document_id AND document.seller_id=s.id WHERE s.id=NEW.seller_id AND s.user_id=NEW.owner_id AND p.participation_route='managed_maker' AND p.application_stage IN('approved_for_activation','active') AND revision.identity_revision=JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.sources.identityRevision')) AND revision.bank_revision=JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.sources.bankRevision')) AND (
    (beneficiary.id=JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.sources.beneficiaryVersionId')) AND beneficiary.identity_revision=revision.identity_revision AND (beneficiary.verified_by<>s.user_id OR (
        HEX(beneficiary.verified_by)=HEX(s.user_id) AND HEX(NEW.reviewed_by)=HEX(s.user_id)
        AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
          WHERE HEX(sa.id)=HEX(s.user_id) AND HEX(sr.user_id)=HEX(sa.id)
            AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin')))) AND document.status='verified' AND (document.valid_until IS NULL OR document.valid_until>NEW.reviewed_at))
    OR (JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.sources.payeeSource'))='seller_identity'
       AND JSON_TYPE(JSON_EXTRACT(NEW.scope_json,'$.sources.bankReference'))='NULL'
       AND JSON_TYPE(JSON_EXTRACT(NEW.scope_json,'$.sources.beneficiaryVersionId'))='NULL'
       AND trim(s.legal_name)<>''
       AND HEX(JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.material.beneficiaryIdentity.holder')))=HEX(s.legal_name)
       AND JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.material.beneficiaryIdentity.ownershipBasis'))=CASE WHEN s.applicant_type='company' THEN 'same_legal_entity' ELSE 'same_person' END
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
           AND HEX(original_id.id)=HEX(JSON_UNQUOTE(JSON_EXTRACT(review.next_json,'$.managedIdentityDetailId')))
         WHERE holder.id=NEW.seller_id AND HEX(holder.user_id)=HEX(NEW.owner_id)
           AND holder.applicant_type='individual' AND holder.tax_mode='NONE'
           AND route.participation_route='managed_maker'
           AND rev.identity_revision=JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.sources.identityRevision'))
           AND rev.identity_revision=JSON_UNQUOTE(JSON_EXTRACT(review.next_json,'$.managedIdentityRevision'))
           AND review.action IN ('seller.application.approved_for_activation','seller.maker_id_number.reviewed')
           AND review.created_at BETWEEN original_id.created_at AND NEW.reviewed_at
           AND review.actor_id IS NOT NULL AND HEX(JSON_UNQUOTE(JSON_EXTRACT(review.next_json,'$.actorRole')))=HEX('super_admin')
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
           AND HEX(detail.government_id_type)=HEX(JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.material.identityFacts.governmentIdType')))
           AND HEX(detail.government_id_description)=HEX(JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.material.identityFacts.governmentIdDescription')))
       )))
  ) AND JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.material.sellerId'))=s.id AND JSON_UNQUOTE(JSON_EXTRACT(NEW.scope_json,'$.material.ownerId'))=s.user_id) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_live_current_source_required'; END IF;
END$$
CREATE OR REPLACE TRIGGER managed_live_activation_document_representative_identity BEFORE INSERT ON managed_live_activation_decisions FOR EACH ROW BEGIN
 IF JSON_UNQUOTE(JSON_EXTRACT(NEW.source_json,'$.agreementVersion'))='managed-supplier-maker-2026-10-20-v2' AND NOT EXISTS(SELECT 1 FROM seller_documents proof WHERE proof.seller_id=NEW.seller_id AND proof.kind='representative_identity' AND proof.status='verified' AND proof.reviewed_by IS NOT NULL AND (proof.reviewed_by<>NEW.owner_id OR (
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
    AND HEX(original_id.id)=HEX(JSON_UNQUOTE(JSON_EXTRACT(review.next_json,'$.managedIdentityDetailId')))
  WHERE holder.id=NEW.seller_id AND HEX(holder.user_id)=HEX(NEW.owner_id)
    AND holder.applicant_type='individual' AND holder.tax_mode='NONE'
    AND route.participation_route='managed_maker'
    AND rev.identity_revision=JSON_UNQUOTE(JSON_EXTRACT(NEW.source_json,'$.sources.identityRevision'))
    AND rev.identity_revision=JSON_UNQUOTE(JSON_EXTRACT(review.next_json,'$.managedIdentityRevision'))
    AND review.action IN ('seller.application.approved_for_activation','seller.maker_id_number.reviewed')
    AND review.created_at BETWEEN original_id.created_at AND NEW.created_at
    AND review.actor_id IS NOT NULL AND HEX(JSON_UNQUOTE(JSON_EXTRACT(review.next_json,'$.actorRole')))=HEX('super_admin')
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
        WHERE HEX(accepted.id)=HEX(JSON_UNQUOTE(JSON_EXTRACT(NEW.source_json,'$.acceptedManagedDetailId')))
          AND accepted.seller_id=holder.id AND HEX(accepted.agreement_accepted_by)=HEX(holder.user_id)
          AND HEX(accepted.government_id_type)=HEX(detail.government_id_type)
          AND HEX(accepted.government_id_description)=HEX(detail.government_id_description)
          AND HEX(accepted.agreement_version)=HEX(detail.agreement_version))
) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_live_current_source_required'; END IF;
END$$
DELIMITER ;
