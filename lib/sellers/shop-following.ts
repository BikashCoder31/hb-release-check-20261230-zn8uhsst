import { assertCurrentCustomerScope, CURRENT_CUSTOMER_ROLE_SQL } from '../auth/customer-scope';
import { readControl, showControl } from '../control-centre/access';
import { getPublicMakerProfile, publicMakerSource } from '../db/repositories/customers';
import { digestFormRequest } from '../forms/submission';
import { publicProductVisibility } from '../products/eligibility';
import { offerGuard } from '../products/offer-support';
import { publicProductName } from '../products/truthful-presentation';
import { managedMakerDisplayName } from './participation';

export class FollowError extends Error {
  constructor(message:string,readonly status=409){super(message);}
}
export const validShopId=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(value);
export interface ShopFollowState {following:boolean;revision:string|null}
type Receipt={id:string;shopId:string;kind:string;recorded:number};
const conflict='Your saved shops changed. Refresh to check the latest list.';
const authorized=`EXISTS(SELECT 1 FROM users WHERE id=? AND HEX(id)=HEX(?) AND status='active'
  AND HEX(status)=HEX('active') AND ${CURRENT_CUSTOMER_ROLE_SQL})`;

// Confirmation receipts live only in the recipient's account. A read or unread
// status is independent of the decision. No outbound queue consumes these rows.
const own=`recipient_user_id=? AND HEX(recipient_user_id)=HEX(?) AND audience_role='customer'
  AND channel='in_app' AND related_type='shop_follow' AND template_key IN('shop.followed','shop.unfollowed')`;
const fields='id,related_id AS shopId,template_key AS kind,created_at AS recorded';
const latest=`FROM notification_messages WHERE ${own} AND related_id=? AND HEX(related_id)=HEX(?)
  ORDER BY created_at DESC,id DESC LIMIT 1`;
function state(row:Receipt|null):ShopFollowState {
  return {revision:row?.id??null,following:row?.kind==='shop.followed'};
}

export async function shopFollowState(db:D1Database,actor:string,shopId:string) {
  await assertCurrentCustomerScope(db,actor);
  return state(await db.prepare('SELECT '+fields+' '+latest).bind(actor,actor,shopId,shopId).first<Receipt>());
}

export async function changeShopFollow(db:D1Database,actor:string,body:Record<string,unknown>,now=Date.now()){
  const {shopId,following,revision,requestId}=body;
  if(Object.keys(body).some(key=>!['shopId','following','revision','requestId'].includes(key))||
    !validShopId(shopId)||typeof following!=='boolean'||revision!==null&&!validShopId(revision)||
    typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId))throw new FollowError('Choose one shop to follow or unfollow.',400);
  await assertCurrentCustomerScope(db,actor);
  const key='shop-follow-'+await digestFormRequest([actor,requestId]);
  const kind=following?'shop.followed':'shop.unfollowed';
  const prior=async()=>db.prepare(`SELECT ${fields} FROM notification_messages WHERE ${own} AND request_id=?`)
    .bind(actor,actor,key).first<Receipt>();
  const replay=async(row:Receipt)=>{
    if(row.shopId!==shopId||row.kind!==kind)throw new FollowError(conflict);
    // Return current state even if an older action is retried after unfollowing.
    return shopFollowState(db,actor,shopId);
  };
  const seen=await prior();
  if(seen)return replay(seen);
  const values=[actor,actor,shopId,shopId];
  const current=await db.prepare('SELECT '+fields+' '+latest).bind(...values).first<Receipt>();
  if(state(current).revision!==revision||state(current).following===following)throw new FollowError(conflict);
  const guards=[
    ...offerGuard(db,authorized,[actor,actor]),
    ...offerGuard(db,`HEX(COALESCE((SELECT id ${latest}),''))=HEX(?)`,[...values,revision??'']),
  ];
  let label='';
  if(following){
    const access=await readControl(db,'shopFollowing',shopId);
    if(!access.enabled)throw new FollowError('Following this shop is paused. You can still visit the shop.');
    const maker=await getPublicMakerProfile(db,shopId);
    if(!maker||maker.id!==shopId)throw new FollowError('This shop is no longer available.');
    label=maker.participationRoute==='managed_maker'?managedMakerDisplayName(maker.tradingName):maker.tradingName||'this shop';
    guards.push(...access.guards(),...offerGuard(db,`EXISTS(SELECT 1 ${publicMakerSource()} AND HEX(seller_profiles.id)=HEX(?))`,[shopId,shopId]));
  }
  const recorded=Math.max(now,(current?.recorded??0)+1);
  const id=crypto.randomUUID();
  try{
    await db.batch([...guards,db.prepare(`INSERT INTO notification_messages(
      id,recipient_user_id,audience_role,channel,template_key,subject_en,subject_ne,body_en,body_ne,
      related_type,related_id,status,request_id,created_at,sent_at,read_at)
      VALUES(?,?,'customer','in_app',?,?,?,?,?,'shop_follow',?,'read',?,?,?,?)`)
      .bind(id,actor,kind,following?'Shop followed':'Shop unfollowed',following?'पसल फलो गरियो':'पसल फलो गर्न छोडियो',
        following?'You followed '+label+'. Your saved shops are private.':'You stopped following a shop. Its new items will no longer appear in your list.',
        following?'तपाईंले '+label+' फलो गर्नुभयो। तपाईंको सूची निजी छ।':'तपाईंले पसल फलो गर्न छोड्नुभयो।',
        shopId,key,recorded,recorded,recorded)]);
  }catch(error){
    await assertCurrentCustomerScope(db,actor);
    const saved=await prior();
    if(saved)return replay(saved);
    if(/guard|constraint|duplicate/i.test(String(error)))throw new FollowError(conflict);
    throw error;
  }
  return {revision:id,following};
}

export async function followedShops(db:D1Database,actor:string,page=1) {
  await assertCurrentCustomerScope(db,actor);
  const size=6;
  const latestRows=await db.prepare(`SELECT id,shopId,kind,recorded FROM (
    SELECT ${fields},ROW_NUMBER() OVER(PARTITION BY related_id ORDER BY created_at DESC,id DESC) AS item_rank
    FROM notification_messages WHERE ${own} AND ${authorized}
    ) follows WHERE item_rank=1 AND kind='shop.followed' ORDER BY recorded DESC,id DESC LIMIT ? OFFSET ?`)
    .bind(actor,actor,actor,actor,size+1,(page-1)*size).all<Receipt>();
  const rows=await Promise.all(latestRows.results.slice(0,size).map(async saved=>{
    const shop=await getPublicMakerProfile(db,saved.shopId);
    const name=shop?(shop.participationRoute==='managed_maker'?managedMakerDisplayName(shop.tradingName):shop.tradingName||'Saved shop'):null;
    const alerts=!!shop&&await showControl(db,'shopAlerts',saved.shopId);
    const products=alerts?(await db.prepare(`SELECT products.slug,products.name_en AS name,products.published_at AS since
      FROM products JOIN categories c ON c.id=products.category_id
      WHERE products.seller_id=? AND products.published_at>? AND products.published_at<=? AND c.is_active=1
      AND ${publicProductVisibility()}
      AND HEX(COALESCE((SELECT id ${latest}),''))=HEX(?)
      ORDER BY products.published_at DESC,products.id LIMIT 6`)
      .bind(saved.shopId,saved.recorded,Date.now(),actor,actor,saved.shopId,saved.shopId,saved.id)
      .all<{slug:string;name:string;since:number}>()).results:[];
    return {shopId:saved.shopId,name,revision:saved.id,followedAt:saved.recorded,alerts,
      products:products.map(item=>({...item,name:publicProductName(item.name)}))};
  }));
  return {rows,hasNext:latestRows.results.length>size};
}
