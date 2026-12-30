-- Proposed additive review points extension. For isolated fixtures only.
-- The award is its own immutable credit entry. Daily claims, existing points
-- entries, wallet postings, historical receipts and streaks stay untouched.
CREATE TABLE review_points_awards (
 id VARCHAR(191) PRIMARY KEY,
 review_id VARCHAR(191) NOT NULL UNIQUE REFERENCES product_reviews(id),
 order_item_id VARCHAR(191) NOT NULL UNIQUE REFERENCES order_items(id),
 user_id VARCHAR(191) NOT NULL REFERENCES loyalty_accounts(user_id),
 request_id VARCHAR(191) NOT NULL,
 revision BIGINT NOT NULL REFERENCES loyalty_revisions(revision),
 control_revision VARCHAR(191) NOT NULL,
 local_date VARCHAR(10) NOT NULL,
 awarded_points BIGINT NOT NULL CHECK(awarded_points BETWEEN 1 AND 9007199254740991),
 balance_points BIGINT NOT NULL CHECK(balance_points BETWEEN 1 AND 9007199254740991),
 daily_limit BIGINT NOT NULL CHECK(daily_limit BETWEEN awarded_points AND 9007199254740991),
 total_limit BIGINT NOT NULL CHECK(total_limit BETWEEN daily_limit AND 9007199254740991),
 created_at BIGINT NOT NULL CHECK(created_at BETWEEN 0 AND 253402300799999),
 UNIQUE(user_id,request_id)
);

CREATE INDEX review_points_day ON review_points_awards(local_date);

CREATE INDEX review_points_history ON review_points_awards(user_id,created_at,id);

DELIMITER $$
CREATE TRIGGER review_points_no_update BEFORE UPDATE ON review_points_awards FOR EACH ROW BEGIN
 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='review_points_immutable';
END$$
DELIMITER ;

DELIMITER $$
CREATE TRIGGER review_points_no_delete BEFORE DELETE ON review_points_awards FOR EACH ROW BEGIN
 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='review_points_immutable';
END$$
DELIMITER ;

DROP TRIGGER loyalty_accounts_guard;

DELIMITER $$
CREATE TRIGGER loyalty_accounts_guard BEFORE UPDATE ON loyalty_accounts FOR EACH ROW BEGIN IF NOT(BINARY NEW.user_id <=> BINARY OLD.user_id) OR NEW.created_at<>OLD.created_at OR NEW.balance_points<>COALESCE((SELECT SUM(points) FROM loyalty_points_entries WHERE BINARY user_id=BINARY NEW.user_id),0)+COALESCE((SELECT SUM(awarded_points) FROM review_points_awards WHERE BINARY user_id=BINARY NEW.user_id),0) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='loyalty_account_changed'; END IF; END$$
DELIMITER ;

DROP TRIGGER loyalty_config_guard;

DELIMITER $$
CREATE TRIGGER loyalty_config_guard BEFORE UPDATE ON loyalty_config FOR EACH ROW BEGIN IF NOT(BINARY NEW.id <=> BINARY OLD.id) OR NEW.version<OLD.version
 OR NOT EXISTS(SELECT 1 FROM loyalty_revisions WHERE revision=NEW.current_revision)
 OR (NEW.draft_revision IS NOT NULL AND NOT EXISTS(SELECT 1 FROM loyalty_revisions WHERE revision=NEW.draft_revision))
 OR NEW.issued_points<>COALESCE((SELECT SUM(awarded_points) FROM loyalty_daily_claims),0)+COALESCE((SELECT SUM(awarded_points) FROM review_points_awards),0)
 OR NEW.redeemed_points<>COALESCE((SELECT SUM(points) FROM loyalty_redemptions),0)
 OR NEW.credited_paisa<>COALESCE((SELECT SUM(credit_paisa) FROM loyalty_redemptions),0)
 OR (OLD.issued_points>0 AND (NEW.locked_points_per_block<>OLD.locked_points_per_block OR NEW.locked_credit_paisa_per_block<>OLD.locked_credit_paisa_per_block))
 OR (NEW.issued_points>0 AND NOT EXISTS(SELECT 1 FROM loyalty_revisions WHERE revision=NEW.current_revision AND points_per_block=NEW.locked_points_per_block AND credit_paisa_per_block=NEW.locked_credit_paisa_per_block))
 OR EXISTS(SELECT 1 FROM loyalty_revisions WHERE revision=NEW.current_revision AND ((lifetime_budget_points IS NOT NULL AND lifetime_budget_points<NEW.issued_points) OR (daily_budget_points IS NOT NULL AND daily_budget_points<COALESCE((SELECT MAX(issued_points) FROM loyalty_day_issuance),0)))) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='loyalty_config_changed'; END IF; END$$
DELIMITER ;

DROP TRIGGER loyalty_day_insert_guard;

DELIMITER $$
CREATE TRIGGER loyalty_day_insert_guard BEFORE INSERT ON loyalty_day_issuance FOR EACH ROW BEGIN IF NEW.issued_points<>COALESCE((SELECT SUM(awarded_points) FROM loyalty_daily_claims WHERE local_date=NEW.local_date),0)+COALESCE((SELECT SUM(awarded_points) FROM review_points_awards WHERE local_date=NEW.local_date),0) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='loyalty_day_changed'; END IF; END$$
DELIMITER ;

DROP TRIGGER loyalty_day_update_guard;

DELIMITER $$
CREATE TRIGGER loyalty_day_update_guard BEFORE UPDATE ON loyalty_day_issuance FOR EACH ROW BEGIN IF NOT(BINARY NEW.local_date <=> BINARY OLD.local_date) OR NEW.issued_points<>COALESCE((SELECT SUM(awarded_points) FROM loyalty_daily_claims WHERE local_date=NEW.local_date),0)+COALESCE((SELECT SUM(awarded_points) FROM review_points_awards WHERE local_date=NEW.local_date),0) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='loyalty_day_changed'; END IF; END$$
DELIMITER ;

DELIMITER $$
CREATE TRIGGER review_points_guard BEFORE INSERT ON review_points_awards FOR EACH ROW BEGIN
 IF EXISTS(SELECT 1 FROM review_points_awards prior WHERE prior.id=NEW.id OR prior.review_id=NEW.review_id
    OR prior.order_item_id=NEW.order_item_id OR (prior.user_id=NEW.user_id AND prior.request_id=NEW.request_id))
 OR NEW.local_date<>DATE_FORMAT(DATE_ADD('1970-01-01', INTERVAL FLOOR((NEW.created_at+20700000)/86400000) DAY),'%Y-%m-%d')
 OR NEW.awarded_points>NEW.total_limit-COALESCE((SELECT SUM(awarded_points) FROM review_points_awards),0)
 OR NEW.awarded_points>NEW.daily_limit-COALESCE((SELECT SUM(awarded_points) FROM review_points_awards WHERE local_date=NEW.local_date),0)
 OR NOT EXISTS(SELECT 1 FROM marketplace_settings z WHERE z.`key`='control:reviewRewards'
   AND json_unquote(json_extract(z.value,'$.revision'))=NEW.control_revision
   AND (CASE WHEN json_extract(z.value,'$.planned.at')<=NEW.created_at THEN json_unquote(json_extract(z.value,'$.planned.rule.mode')) ELSE json_unquote(json_extract(z.value,'$.rule.mode')) END)='on'
   AND (CASE WHEN json_extract(z.value,'$.planned.at')<=NEW.created_at THEN json_extract(z.value,'$.planned.rule.reviewPoints') ELSE json_extract(z.value,'$.rule.reviewPoints') END)=NEW.awarded_points
   AND (CASE WHEN json_extract(z.value,'$.planned.at')<=NEW.created_at THEN json_extract(z.value,'$.planned.rule.reviewDailyPoints') ELSE json_extract(z.value,'$.rule.reviewDailyPoints') END)=NEW.daily_limit
   AND (CASE WHEN json_extract(z.value,'$.planned.at')<=NEW.created_at THEN json_extract(z.value,'$.planned.rule.reviewTotalPoints') ELSE json_extract(z.value,'$.rule.reviewTotalPoints') END)=NEW.total_limit
   AND (CASE WHEN json_extract(z.value,'$.planned.at')<=NEW.created_at THEN json_extract(z.value,'$.planned.rule.reviewStartsAt') ELSE json_extract(z.value,'$.rule.reviewStartsAt') END)<=NEW.created_at
   AND (CASE WHEN json_extract(z.value,'$.planned.at')<=NEW.created_at THEN json_extract(z.value,'$.planned.rule.reviewEndsAt') ELSE json_extract(z.value,'$.rule.reviewEndsAt') END)>NEW.created_at)
 OR NOT EXISTS(SELECT 1 FROM loyalty_config c JOIN loyalty_revisions r ON r.revision=c.current_revision
   JOIN users u ON BINARY u.id=BINARY NEW.user_id JOIN loyalty_accounts a ON a.user_id=u.id
   WHERE c.id='default' AND c.paused=0 AND r.enabled=1 AND r.revision=NEW.revision AND u.status='active'
   AND EXISTS(SELECT 1 FROM user_roles WHERE user_id=u.id AND role='customer')
   AND (c.scheduled_for IS NULL OR c.scheduled_for>NEW.created_at)
   AND NEW.created_at>=r.starts_at AND NEW.created_at<r.ends_at
   AND NEW.total_limit<=r.lifetime_budget_points AND NEW.daily_limit<=r.daily_budget_points
   AND NEW.awarded_points<=r.lifetime_budget_points-c.issued_points
   AND NEW.awarded_points<=r.daily_budget_points-COALESCE((SELECT issued_points FROM loyalty_day_issuance WHERE local_date=NEW.local_date),0)
   AND NEW.awarded_points<=9007199254740991-a.balance_points
   AND NEW.balance_points=a.balance_points+NEW.awarded_points)
 OR NOT EXISTS(SELECT 1 FROM product_reviews p JOIN order_items i ON i.id=p.order_item_id
   JOIN orders o ON o.id=i.order_id JOIN seller_profiles s ON s.id=i.seller_id
   JOIN audit_logs e ON e.subject_id=p.id AND e.actor_id=p.customer_id AND e.action='review.submitted' AND e.subject_type='product_review'
   WHERE BINARY p.id=BINARY NEW.review_id AND p.status='published' AND p.moderated_by IS NOT NULL
   AND p.moderated_by<>p.customer_id AND s.user_id<>p.customer_id AND BINARY p.customer_id=BINARY NEW.user_id
   AND BINARY p.order_item_id=BINARY NEW.order_item_id AND p.product_id=i.product_id AND BINARY o.customer_id=BINARY NEW.user_id
   AND i.fulfillment_status='delivered' AND o.status IN ('dispatched','delivered') AND o.payment_status='paid' AND i.line_total_paisa>0
   AND json_extract(e.next_json,'$.reviewReward.points')=NEW.awarded_points
   AND json_extract(e.next_json,'$.reviewReward.until')>NEW.created_at
   AND json_extract(e.next_json,'$.reviewReward.from')<=p.created_at
   AND json_extract(e.next_json,'$.reviewReward.after')<=NEW.created_at
   AND NOT EXISTS(SELECT 1 FROM return_requests t WHERE t.order_item_id=i.id AND t.status<>'rejected')
   AND NOT EXISTS(SELECT 1 FROM refunds f WHERE f.order_id=o.id AND f.status<>'rejected')
   AND EXISTS(SELECT 1 FROM audit_logs m WHERE m.action='review.publish' AND m.subject_id=p.id
     AND m.subject_type='product_review' AND m.actor_id=p.moderated_by)) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='review_points_unavailable'; END IF;
END$$
DELIMITER ;

DELIMITER $$
CREATE TRIGGER review_points_post AFTER INSERT ON review_points_awards FOR EACH ROW BEGIN
 UPDATE loyalty_accounts SET balance_points=balance_points+NEW.awarded_points WHERE user_id=NEW.user_id;
 UPDATE loyalty_day_issuance SET issued_points=issued_points+NEW.awarded_points WHERE local_date=NEW.local_date;
 INSERT INTO loyalty_day_issuance(local_date,issued_points) SELECT NEW.local_date,NEW.awarded_points
   WHERE NOT EXISTS(SELECT 1 FROM loyalty_day_issuance WHERE local_date=NEW.local_date);
 UPDATE loyalty_config SET issued_points=issued_points+NEW.awarded_points,
   locked_points_per_block=(SELECT points_per_block FROM loyalty_revisions WHERE revision=NEW.revision),
   locked_credit_paisa_per_block=(SELECT credit_paisa_per_block FROM loyalty_revisions WHERE revision=NEW.revision)
   WHERE id='default';
END$$
DELIMITER ;
