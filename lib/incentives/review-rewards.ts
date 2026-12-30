import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { offerGuard } from '../products/offer-support';
import { itemDeliverySql } from '../returns/item-delivery';
import { parseReturnPolicySnapshot } from '../returns/validation';
import { nepalRewardDay } from './loyalty-policy';
import { reviewLedgerPresent, reviewFundingPlan } from './review-reward-funding';

export class ReviewRewardError extends Error {}
export interface ReviewOffer {
  points: number;
  from: number;
  until: number;
  after: number;
  revision: string;
}
export interface AwardReceipt {
  awardId: string;
  awardedPoints: number;
  balancePoints: number;
}
const purchase = `FROM order_items i JOIN orders o ON o.id=i.order_id JOIN seller_profiles s ON s.id=i.seller_id
  WHERE i.id=? AND HEX(o.customer_id)=HEX(?) AND s.user_id<>o.customer_id AND i.product_id IS NOT NULL
  AND o.status IN ('delivered','dispatched') AND o.payment_status='paid' AND o.grand_total_paisa>0
  AND i.fulfillment_status='delivered' AND i.line_total_paisa>0
  AND (SELECT COUNT(DISTINCT e.created_at) FROM order_item_status_events e WHERE e.order_item_id=i.id AND e.to_status='delivered')<=1
  AND NOT EXISTS(SELECT 1 FROM return_requests t WHERE t.order_item_id=i.id AND t.status<>'rejected')
  AND NOT EXISTS(SELECT 1 FROM refunds f WHERE f.order_id=o.id AND f.status<>'rejected')`;

async function purchaseWindow(db:D1Database, itemId:string, userId:string, now:number) {
  const delivery=itemDeliverySql('i','o');
  const row=await db.prepare(`SELECT ${delivery} AS delivered,o.return_policy_snapshot_json AS policy ${purchase}`)
    .bind(itemId,userId).first<{delivered:number|null;policy:string}>();
  if (!row?.delivered || !Number.isSafeInteger(row.delivered) || row.delivered<0 || row.delivered>now) return null;
  let policy;
  try {policy=parseReturnPolicySnapshot(row.policy);} catch {return null;}
  if (![policy.generalRequestWindowDays,policy.sealedGoodsWindowDays,policy.deliveryDamageEvidenceWindowHours]
    .every(value=>Number.isSafeInteger(value)&&value>=0)) return null;
  const days=Math.max(policy.generalRequestWindowDays,policy.sealedGoodsWindowDays);
  const after=Math.max(nepalRewardDay(row.delivered).nextClaimAt + days*86_400_000,
    row.delivered+policy.deliveryDamageEvidenceWindowHours*3_600_000+1);
  if (!Number.isSafeInteger(after) || days<0) return null;
  return {after,guards:()=>offerGuard(db,`EXISTS(SELECT 1 ${purchase} AND ${delivery}=? AND HEX(o.return_policy_snapshot_json)=HEX(?))`,
    [itemId,userId,row.delivered,row.policy])};
}

async function funding(db:D1Database, now:number) {
  const control=await readControl(db,'reviewRewards',null,now);
  if (!control.enabled || !control.setting.revision) return null;
  const rule=control.setting.rule;
  if (!rule.reviewStartsAt || rule.reviewStartsAt>now) return null;
  const plan=await reviewFundingPlan(db,rule,now);
  if(!plan) return null;
  const clock=checkoutCommitClock(db);
  const day=nepalRewardDay(now);
  return {
    points:rule.reviewPoints!, from:rule.reviewStartsAt, until:rule.reviewEndsAt!, revision:control.setting.revision,
    daily:rule.reviewDailyPoints!, total:rule.reviewTotalPoints!,
    revisionAtPosting:plan.revision, publishDue:plan.publishDue,
    guards:()=>[...control.guards(),...plan.guards(), ...offerGuard(db,
      `${clock}>=? AND ${clock}<?`,
      [Math.max(rule.reviewStartsAt!,day.nextClaimAt-86_400_000),Math.min(rule.reviewEndsAt!,day.nextClaimAt)])],
  };
}

async function invitation(db:D1Database, userId:string, itemId:string, now:number) {
  const terms=await funding(db,now);
  if (!terms) return null;
  if(await db.prepare('SELECT 1 FROM product_reviews WHERE order_item_id=?').bind(itemId).first()) return null;
  const window=await purchaseWindow(db,itemId,userId,now);
  if (!window || window.after>=terms.until) return null;
  const offer:ReviewOffer={points:terms.points,from:terms.from,until:terms.until,after:window.after,revision:terms.revision};
  return {offer,guards:()=>[...terms.guards(),...window.guards()]};
}

export async function reviewOffer(db:D1Database, userId:string, itemId:string) {
  try { return (await invitation(db,userId,itemId,Date.now()))?.offer ?? null; }
  catch { return null; }
}

export async function prepareReviewOffer(db:D1Database, userId:string, itemId:string, now:number, expected:string) {
  const next=await invitation(db,userId,itemId,now);
  if (!next || JSON.stringify(next.offer)!==expected) {
    throw new ReviewRewardError('The points offer changed. Refresh to check it or untick the offer to send your review.');
  }
  return next;
}

export function recordedOffer(json:string|null):ReviewOffer|null {
  try {
    const value=json && JSON.parse(json)?.reviewReward;
    if (!value || ![value.points,value.from,value.until,value.after].every(Number.isSafeInteger) || value.points<1 ||
      !value.revision || value.from>=value.until || value.after>=value.until) return null;
    return value as ReviewOffer;
  } catch { return null; }
}

const source=`FROM product_reviews p JOIN audit_logs e ON e.subject_id=p.id AND e.actor_id=p.customer_id
  AND e.action='review.submitted' AND e.subject_type='product_review'
  WHERE p.id=? AND HEX(p.customer_id)=HEX(?) AND EXISTS(SELECT 1 FROM order_items z WHERE z.id=p.order_item_id AND z.product_id=p.product_id) AND p.status='published'
    AND p.moderated_by IS NOT NULL AND p.moderated_by<>p.customer_id
    AND EXISTS(SELECT 1 FROM audit_logs m WHERE m.action='review.publish' AND m.subject_id=p.id
      AND m.subject_type='product_review' AND m.actor_id=p.moderated_by)`;

export type ReviewClaimState = {points:number; state:'earned'|'ready'|'waiting'|'closed'|'paused'; after:number; until:number};

async function eligibleReview(db:D1Database, userId:string, reviewId:string, now:number) {
  const row=await db.prepare(`SELECT p.order_item_id AS itemId,e.next_json AS snapshot ${source}`)
    .bind(reviewId,userId).first<{itemId:string;snapshot:string}>();
  const offer=recordedOffer(row?.snapshot??null);
  if (!offer || !row) return null;
  const terms=await funding(db,now);
  const window=await purchaseWindow(db,row.itemId,userId,now);
  const after=Math.max(window?.after??0,offer.after);
  const until=Math.min(terms?.until??offer.until,offer.until);
  const state:ReviewClaimState['state']=!window || now>=until || after>=until?'closed':
    !terms || terms.points!==offer.points || terms.from!==offer.from?'paused':now<after?'waiting':'ready';
  return {state,after,until,points:offer.points,terms,window,itemId:row.itemId,snapshot:row.snapshot};
}

export async function reviewClaimState(db:D1Database,userId:string,reviewId:string):Promise<ReviewClaimState|null> {
  try {
    if (!await reviewLedgerPresent(db)) return null;
    const earned=await db.prepare('SELECT awarded_points AS points FROM review_points_awards WHERE user_id=? AND review_id=?')
      .bind(userId,reviewId).first<{points:number}>();
    if (earned) return {state:'earned',points:earned.points,after:0,until:0};
    const status=await eligibleReview(db,userId,reviewId,Date.now());
    if (!status) return null;
    return {state:status.state,after:status.after,until:status.until,points:status.points};
  } catch { return null; }
}

const customer=`EXISTS(SELECT 1 FROM users u JOIN user_roles r ON r.user_id=u.id AND r.role='customer'
  WHERE HEX(r.user_id)=HEX(u.id) AND HEX(r.role)=HEX('customer')
    AND HEX(u.id)=HEX(?) AND HEX(u.auth_subject)=HEX(?) AND HEX(u.status)=HEX('active'))`;

export async function claimReviewPoints(db:D1Database,input:{
  userId:string;authSubject:string;reviewId:string;requestId:string;now:number;
}):Promise<AwardReceipt> {
  const {userId,authSubject,reviewId,requestId,now}=input;
  const identity=[userId,authSubject];
  const unavailable='This offer is unavailable. Check the review, the claim dates and the points limit.';
  if (!await reviewLedgerPresent(db)) throw new ReviewRewardError(unavailable);
  const replay=async()=>{
    if (!await db.prepare('SELECT 1 WHERE '+customer).bind(...identity).first()) throw new ReviewRewardError('Sign in again to check this review.');
    const result=await db.prepare(`SELECT id AS awardId,review_id AS reviewId,request_id AS requestId,awarded_points AS awardedPoints,
      balance_points AS balancePoints FROM review_points_awards WHERE user_id=? AND (review_id=? OR request_id=?)`)
      .bind(userId,reviewId,requestId).first<AwardReceipt & {reviewId:string;requestId:string}>();
    if (!result) return null;
    if (result.reviewId!==reviewId || result.requestId!==requestId) throw new ReviewRewardError('This review or request already earned points. Check Rewards.');
    return {awardId:result.awardId,awardedPoints:result.awardedPoints,balancePoints:result.balancePoints};
  };
  const prior=await replay();
  if (prior) return prior;
  const claim=await eligibleReview(db,userId,reviewId,now);
  if (claim?.state!=='ready' || !claim.terms || !claim.window) {
    // An identical in-flight claim may have consumed the last available
    // points while this request was checking the schema and funding.
    const confirmed=await replay();
    if (confirmed) return confirmed;
    throw new ReviewRewardError(unavailable);
  }
  const {terms}=claim;
  const posting=await db.prepare(`SELECT COALESCE((SELECT balance_points FROM loyalty_accounts WHERE user_id=?),0) AS balance FROM loyalty_config WHERE id='default'`)
    .bind(userId).first<{balance:number}>();
  if (!posting || !Number.isSafeInteger(posting.balance+claim.points)) throw new ReviewRewardError(unavailable);
  const awardId=crypto.randomUUID();
  const clock=checkoutCommitClock(db);
  try {
    await db.batch([
      db.prepare('UPDATE wallet_accounts SET balance_paisa=balance_paisa WHERE user_id=?').bind(userId),
      db.prepare('UPDATE users SET updated_at=updated_at WHERE id=?').bind(userId),
      db.prepare("UPDATE user_roles SET assigned_at=assigned_at WHERE user_id=? AND role='customer'").bind(userId),
      ...offerGuard(db,customer,identity),
      db.prepare('INSERT INTO loyalty_accounts(user_id,created_at) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM loyalty_accounts WHERE user_id=?)')
        .bind(userId,now,userId),
      db.prepare('UPDATE loyalty_accounts SET balance_points=balance_points WHERE user_id=?').bind(userId),
      db.prepare("UPDATE loyalty_config SET version=version WHERE id='default'"),
      ...claim.window.guards(),...terms.guards(),...terms.publishDue(),
      ...offerGuard(db,`EXISTS(SELECT 1 ${source} AND p.order_item_id=? AND HEX(e.next_json)=HEX(?)) AND ${clock}>=? AND ${clock}<?`,
        [reviewId,userId,claim.itemId,claim.snapshot,claim.after,claim.until]),
      db.prepare(`INSERT INTO review_points_awards(id,review_id,order_item_id,user_id,request_id,revision,control_revision,
        local_date,awarded_points,balance_points,daily_limit,total_limit,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(awardId,reviewId,claim.itemId,userId,requestId,terms.revisionAtPosting,terms.revision,nepalRewardDay(now).localDate,
          claim.points,posting.balance+claim.points,terms.daily,terms.total,now),
      db.prepare(`INSERT INTO notification_messages(id,recipient_user_id,audience_role,channel,template_key,
        subject_en,subject_ne,body_en,body_ne,related_type,related_id,status,request_id,created_at,sent_at)
        VALUES(?,?,'customer','in_app','review_points','Review points added','समीक्षाका अंक थपिए',?,?,
          'review_points',?,'sent',?,?,?)`)
        .bind(crypto.randomUUID(),userId,claim.points+' points were added to your Rewards balance.',
          'तपाईंको खातामा '+claim.points+' अंक थपिए।',awardId,'review-points-'+awardId,now,now),
      ...offerGuard(db,`${customer} AND EXISTS(SELECT 1 FROM review_points_awards a JOIN loyalty_accounts l ON l.user_id=a.user_id
        JOIN loyalty_config c ON c.id='default' JOIN loyalty_day_issuance d ON d.local_date=a.local_date
        WHERE a.id=? AND a.balance_points=l.balance_points
        AND c.issued_points=COALESCE((SELECT SUM(awarded_points) FROM loyalty_daily_claims),0)
         +COALESCE((SELECT SUM(awarded_points) FROM review_points_awards),0)
        AND d.issued_points=COALESCE((SELECT SUM(awarded_points) FROM loyalty_daily_claims WHERE local_date=d.local_date),0)
         +COALESCE((SELECT SUM(awarded_points) FROM review_points_awards WHERE local_date=d.local_date),0))`,[...identity,awardId]),
    ]);
  } catch {
    const confirmed=await replay();
    if (confirmed) return confirmed;
    throw new ReviewRewardError('No award was confirmed. Refresh to check your review and points before trying again.');
  }
  const confirmed=await replay();
  if (!confirmed) throw new ReviewRewardError(unavailable);
  return confirmed;
}

export type ReviewInboxItem={
  reviewId:string;
  orderNumber:string;
  product:string;
  points:number;
  state:'pending'|'published'|'paused'|'waiting';
  until:number;
  after:number;
};

// The buyer can find their way back after the last review button disappears.
// No private answers or moderation text leave this repository.
export async function reviewRewardInbox(db:D1Database,userId:string,now=Date.now(),page=1) {
  const empty={rows:[] as ReviewInboxItem[],more:false,page:1};
  if(!Number.isSafeInteger(page)||page<1||page>10000) page=1;
  try{
    if(!await reviewLedgerPresent(db)) return empty;
    const deadline="CASE WHEN json_valid(e.next_json) THEN json_extract(e.next_json,'$.reviewReward.until') END";
    const items=await db.prepare(`SELECT p.id,p.status,o.order_number AS number,i.product_name_snapshot AS product,
      e.next_json AS snapshot FROM product_reviews p
      JOIN audit_logs e ON e.subject_id=p.id AND e.actor_id=p.customer_id AND e.action='review.submitted' AND e.subject_type='product_review'
      JOIN order_items i ON i.id=p.order_item_id AND i.product_id=p.product_id
      JOIN orders o ON o.id=i.order_id AND o.customer_id=p.customer_id
      WHERE HEX(p.customer_id)=HEX(?) AND p.status IN ('pending','published')
      AND o.status IN ('delivered','dispatched') AND i.fulfillment_status='delivered' AND ${deadline}>?
      AND NOT EXISTS(SELECT 1 FROM review_points_awards a WHERE a.review_id=p.id)
      ORDER BY ${deadline},p.id LIMIT 7 OFFSET ?`).bind(userId,now,(page-1)*6)
      .all<{id:string;status:string;number:string;product:string;snapshot:string}>();
    if(!items.results.length) return {...empty,page};
    const terms=await funding(db,now);
    const rows:ReviewInboxItem[]=[];
    for(const item of items.results.slice(0,6)) {
      const offer=recordedOffer(item.snapshot);
      if(!offer||offer.until<=now) continue;
      const state=item.status==='pending'?'pending':!terms||terms.points!==offer.points||terms.from!==offer.from?
        'paused':now<offer.after?'waiting':'published';
      rows.push({reviewId:item.id,orderNumber:item.number,product:item.product,points:offer.points,
        state,after:offer.after,until:Math.min(terms?.until??offer.until,offer.until)});
    }
    return {rows,page,more:items.results.length>6};
  } catch { return empty; }
}
