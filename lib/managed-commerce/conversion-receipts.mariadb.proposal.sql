-- Proposal for a disposable MariaDB 10.11 fixture after the complete base schema.
-- Do not apply to a retained database. Release manifests and the schema parity
-- contract would require a separate review before any real upgrade.
-- Replace the column check and the optional exact parity check atomically.
ALTER TABLE manual_receipt_uses
 DROP CONSTRAINT IF EXISTS hb_ck_manual_receipt_uses_6e9adcb579,
 MODIFY COLUMN kind VARCHAR(191) NOT NULL CHECK(kind IN('order','cod','return','seller_conversion')),
 ADD CONSTRAINT conversion_receipt_kind_exact CHECK(HEX(kind) IN(HEX('order'),HEX('cod'),HEX('return'),HEX('seller_conversion')));

-- Preserve the original manual_receipt_uses row shape for every existing caller.
-- These keys enforce one approval per complete incoming payment and vice versa.
CREATE TABLE seller_conversion_fee_allocations (
 approval_id VARCHAR(191) PRIMARY KEY REFERENCES audit_logs(id),
 receipt_id VARCHAR(191) NOT NULL UNIQUE REFERENCES company_money_receipts(id),
 use_id VARCHAR(191) NOT NULL UNIQUE REFERENCES manual_receipt_uses(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
DELIMITER $$
CREATE TRIGGER conversion_credit_required BEFORE INSERT ON manual_receipt_uses FOR EACH ROW
BEGIN
 IF NEW.kind='seller_conversion' AND (NEW.state<>'allocated' OR NEW.revision<>0 OR NOT EXISTS(
 SELECT 1 FROM audit_logs a JOIN seller_profiles s ON s.id=a.subject_id
 JOIN users reviewer ON HEX(reviewer.id)=HEX(a.actor_id) AND HEX(reviewer.status)=HEX('active')
 JOIN user_roles approval ON HEX(approval.user_id)=HEX(reviewer.id) AND HEX(approval.role)=HEX('super_admin')
 JOIN company_money_receipts r ON r.id=NEW.receipt_id
 JOIN company_payment_account_current c ON c.version_id=r.account_version_id AND c.currency='NPR'
 WHERE HEX(a.id)=HEX(NEW.target_id) AND a.subject_type='seller_conversion' AND a.action='seller.conversion.fee_hold'
 AND HEX(a.actor_id)=HEX(NEW.created_by) AND s.user_id<>a.actor_id AND r.created_by<>s.user_id
 AND (r.created_by<>COALESCE(JSON_VALUE(a.command_result_json,'$.helper.id'),'') OR HEX(r.created_by)=HEX(a.actor_id))
 AND HEX(JSON_VALUE(a.command_result_json,'$.owner'))=HEX(s.user_id)
 AND CAST(JSON_VALUE(a.command_result_json,'$.quote.due') AS SIGNED)=NEW.amount_minor
 AND HEX(r.payer_reference)=HEX(CONCAT('REG-',a.id)) AND HEX(r.payer_user_id)=HEX(s.user_id) AND r.kind='bank_credit' AND r.status='verified'
 AND r.bank_at>=a.created_at AND r.confirmed_at>=r.bank_at AND r.amount_minor=NEW.amount_minor AND r.currency='NPR'
 AND NOT EXISTS(SELECT 1 FROM audit_logs n WHERE n.subject_type=a.subject_type AND n.subject_id=a.subject_id
   AND (n.created_at>a.created_at OR (n.created_at=a.created_at AND n.id>a.id)))
 AND NOT EXISTS(SELECT 1 FROM company_receipt_reversals z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM manual_receipt_uses u WHERE u.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM seller_recovery_allocations z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM company_receipt_conflicts x WHERE x.receipt_id=r.id AND x.user_id IN (a.actor_id,r.created_by)
   AND NOT (HEX(r.created_by)=HEX(a.actor_id) AND HEX(x.recorded_by)=HEX(a.actor_id) AND EXISTS(
     SELECT 1 FROM company_payment_account_versions v WHERE v.id=r.account_version_id
     AND JSON_CONTAINS(v.conflicts_json,JSON_QUOTE(a.actor_id))=1)))))
 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='conversion_verified_credit_required'; END IF;
END$$
CREATE TRIGGER conversion_credit_used AFTER INSERT ON manual_receipt_uses FOR EACH ROW
BEGIN
 IF NEW.kind='seller_conversion' THEN
 INSERT INTO seller_conversion_fee_allocations(approval_id,receipt_id,use_id) VALUES(NEW.target_id,NEW.receipt_id,NEW.id);
 END IF;
END$$
CREATE TRIGGER conversion_credit_immutable BEFORE UPDATE ON seller_conversion_fee_allocations FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='conversion_credit_immutable'; END$$
CREATE TRIGGER conversion_credit_retained BEFORE DELETE ON seller_conversion_fee_allocations FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='conversion_credit_retained'; END$$
DELIMITER ;
CREATE VIEW seller_conversion_ledger_v1 AS SELECT 1 AS ready;
