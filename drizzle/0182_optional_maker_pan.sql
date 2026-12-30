-- A maker's government ID remains mandatory. Only validate personal PAN
-- evidence when the activation decision actually cites that document.
DROP TRIGGER managed_live_activation_document_pan_certificate;
--> statement-breakpoint
CREATE TRIGGER managed_live_activation_document_pan_certificate BEFORE INSERT ON managed_live_activation_decisions
WHEN json_extract(NEW.source_json,'$.agreementVersion')='managed-supplier-maker-2026-10-20-v2'
 AND EXISTS (
  SELECT 1 FROM json_each(NEW.source_json,'$.sources.documents') cited
  WHERE json_extract(cited.value,'$.kind')='pan_certificate' AND NOT EXISTS (
   SELECT 1 FROM seller_documents proof
   WHERE proof.seller_id=NEW.seller_id AND proof.kind='pan_certificate'
    AND proof.id=json_extract(cited.value,'$.id') AND proof.status='verified'
    AND proof.reviewed_by IS NOT NULL AND (proof.reviewed_by<>NEW.owner_id OR (
     HEX(proof.reviewed_by)=HEX(NEW.owner_id) AND HEX(NEW.actor_id)=HEX(NEW.owner_id)
     AND EXISTS(SELECT 1 FROM users sa JOIN user_roles sr ON sr.user_id=sa.id
      WHERE HEX(sa.id)=HEX(NEW.owner_id) AND HEX(sr.user_id)=HEX(sa.id)
       AND HEX(sa.status)=HEX('active') AND HEX(sr.role)=HEX('super_admin'))))
    AND proof.reviewed_at IS NOT NULL AND (proof.valid_until IS NULL OR proof.valid_until>NEW.created_at)
    AND NOT EXISTS (SELECT 1 FROM seller_documents newer WHERE newer.seller_id=proof.seller_id
     AND newer.kind=proof.kind AND newer.status='verified'
     AND (newer.uploaded_at>proof.uploaded_at OR (newer.uploaded_at=proof.uploaded_at AND newer.id>proof.id)))
  )
 )
BEGIN SELECT RAISE(ABORT,'managed_live_current_source_required'); END;
