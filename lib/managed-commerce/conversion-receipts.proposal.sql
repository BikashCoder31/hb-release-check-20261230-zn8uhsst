-- Isolated SQLite schema proposal only. For a fresh installation, substitute
-- this definition at the CREATE TABLE in 0098. Keep every native balance,
-- recovery, refund, immutable-use and reversal trigger. No retained DB writes.
CREATE TABLE manual_receipt_uses(
 id TEXT PRIMARY KEY,receipt_id TEXT NOT NULL REFERENCES company_money_receipts(id),kind TEXT NOT NULL CHECK(kind IN('order','cod','return','seller_conversion')),
 target_id TEXT NOT NULL,amount_minor INTEGER NOT NULL CHECK(amount_minor>0 AND amount_minor<=9007199254740991),state TEXT NOT NULL CHECK(state IN('allocated','reserved','returned','released')),
 created_by TEXT NOT NULL REFERENCES users(id),created_at INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0)
);
--> statement-breakpoint
-- Install these statements after the original receipt guards.
CREATE UNIQUE INDEX conversion_charge_once ON manual_receipt_uses(target_id) WHERE kind='seller_conversion';
--> statement-breakpoint
CREATE UNIQUE INDEX conversion_credit_once ON manual_receipt_uses(receipt_id) WHERE kind='seller_conversion';
--> statement-breakpoint
CREATE TRIGGER conversion_credit_required BEFORE INSERT ON manual_receipt_uses
WHEN NEW.kind='seller_conversion' AND (NEW.state<>'allocated' OR NEW.revision<>0 OR NOT EXISTS(
 SELECT 1 FROM audit_logs a JOIN seller_profiles s ON s.id=a.subject_id
 JOIN users reviewer ON reviewer.id=a.actor_id AND reviewer.status='active'
 JOIN user_roles approval ON approval.user_id=reviewer.id AND approval.role='super_admin'
 JOIN company_money_receipts r ON r.id=NEW.receipt_id
 JOIN company_payment_account_current c ON c.version_id=r.account_version_id AND c.currency='NPR'
 WHERE a.id=NEW.target_id AND a.subject_type='seller_conversion' AND a.action='seller.conversion.fee_hold'
 AND a.actor_id=NEW.created_by AND s.user_id<>a.actor_id AND r.created_by<>s.user_id
 AND (r.created_by<>COALESCE(json_extract(a.command_result_json,'$.helper.id'),'') OR r.created_by=a.actor_id)
 AND json_extract(a.command_result_json,'$.owner')=s.user_id AND json_extract(a.command_result_json,'$.quote.due')=NEW.amount_minor
 AND r.payer_reference='REG-'||a.id AND r.payer_user_id=s.user_id AND r.kind='bank_credit' AND r.status='verified'
 AND r.bank_at>=a.created_at AND r.confirmed_at>=r.bank_at AND r.amount_minor=NEW.amount_minor AND r.currency='NPR'
 AND NOT EXISTS(SELECT 1 FROM audit_logs n WHERE n.subject_type=a.subject_type AND n.subject_id=a.subject_id
   AND (n.created_at>a.created_at OR (n.created_at=a.created_at AND n.id>a.id)))
 AND NOT EXISTS(SELECT 1 FROM company_receipt_reversals z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM manual_receipt_uses u WHERE u.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM seller_recovery_allocations z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM company_receipt_conflicts x WHERE x.receipt_id=r.id AND x.user_id IN (a.actor_id,r.created_by)
   AND NOT (r.created_by=a.actor_id AND x.recorded_by=a.actor_id AND EXISTS(
     SELECT 1 FROM company_payment_account_versions v,json_each(v.conflicts_json) interest
     WHERE v.id=r.account_version_id AND interest.value=a.actor_id)))))
BEGIN SELECT RAISE(ABORT,'conversion_verified_credit_required'); END;
--> statement-breakpoint
-- Install the readiness view last. The app requires this opt-in marker.
CREATE VIEW seller_conversion_ledger_v1 AS SELECT 1 AS ready;
