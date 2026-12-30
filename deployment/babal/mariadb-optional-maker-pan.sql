-- Preserve the separate mandatory government ID guard. A maker's optional
-- PAN needs current proof only when cited by the activation decision.
DELIMITER $$
CREATE OR REPLACE TRIGGER managed_live_activation_document_pan_certificate BEFORE INSERT ON managed_live_activation_decisions FOR EACH ROW BEGIN
 IF JSON_UNQUOTE(JSON_EXTRACT(NEW.source_json,'$.agreementVersion'))='managed-supplier-maker-2026-10-20-v2'
 AND EXISTS (
  SELECT 1 FROM JSON_TABLE(NEW.source_json,'$.sources.documents[*]'
   COLUMNS(kind VARCHAR(64) PATH '$.kind', document_id TEXT PATH '$.id')) AS cited
  WHERE cited.kind='pan_certificate' AND NOT EXISTS (
   SELECT 1 FROM seller_documents proof
   WHERE proof.seller_id=NEW.seller_id AND proof.kind='pan_certificate'
    AND BINARY proof.id=BINARY cited.document_id AND proof.status='verified'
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
 ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='managed_live_current_source_required'; END IF;
END$$
DELIMITER ;
