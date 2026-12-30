import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readyRegisteredSeller } from './ready-registered-seller';
import { completeVersionFixture } from './complete-version-fixture';
import { publishForm } from './loyalty-fixture';
import { readControl } from '../../lib/control-centre/access';
import { saveControl } from '../../lib/control-centre/management';
import { createProductReview, moderateProductReview } from '../../lib/db/repositories/customers';
import { reviewOffer } from '../../lib/incentives/review-rewards';

export async function reviewRewardFixture() {
  const now=Date.now();
  const f=await completeVersionFixture(now);
  const {sqlite}=f;
  // SQLite has one connection in this fixture. D1 batches must commit in order
  // even as two claim handlers run their eligibility reads concurrently.
  let writer = Promise.resolve();
  const db = {
    prepare: f.db.prepare.bind(f.db),
    batch(statements: D1PreparedStatement[]) {
      const commit = writer.then(()=>f.db.batch(statements));
      writer = commit.then(()=>undefined,()=>undefined);
      return commit;
    },
  } as D1Database;
  try {
    assert.ok(sqlite.prepare('PRAGMA database_list').all().every(row=>row.file===''));
    sqlite.exec("DELETE FROM seller_restrictions WHERE seller_id='registered'");
    await readyRegisteredSeller(f,true);
    sqlite.exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at) VALUES('super','super@local.hastabazaar.test','Staff','active',1,1);
      INSERT INTO categories(id,slug,name_en,is_active,sort_order,created_at,updated_at) VALUES('cups','cups','Cups',1,1,1,1);
      INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,inventory_quantity,producer,country_of_origin,materials,return_eligible,status,created_at,updated_at)
      VALUES('cup','registered','cups','cup','CUP','Clay cup','Clay cup',10000,7,'Maker','NP','Clay',1,'published',1,1);`);
    for (const name of ['staff.loyalty-settings','account.daily-reward','account.points-redemption','account.review']) await publishForm(db,name);
    sqlite.exec(`INSERT INTO loyalty_revisions(revision,enabled,daily_points,points_per_block,credit_paisa_per_block,starts_at,ends_at,
      daily_budget_points,lifetime_budget_points,created_by,request_id,reason,form_version_id,created_at)
      VALUES(1,1,10,100,1000,0,253402300799999,1000,10000,'reviewer','loyalty-live','Fixture','staff.loyalty-settings-v1',1);
      UPDATE loyalty_config SET current_revision=1,paused=0;`);
    const install=async()=>sqlite.exec(await readFile(new URL('../../lib/incentives/review-rewards-sqlite.sql',import.meta.url),'utf8'));
    const rule={mode:'on',shops:[],checks:[],reviewPoints:50,reviewDailyPoints:100,reviewTotalPoints:200,
      reviewStartsAt:now-30000,reviewEndsAt:now+60*86400000};
    const configure=async(options:Partial<typeof rule>={})=>{
      const {setting}=await readControl(db,'reviewRewards');
      return saveControl(db,'reviewer',{key:'reviewRewards',rule:{...rule,...options},reason:'Equal rewards for verified reviews',
        revision:setting.revision,starts:null,currentStart:null});
    };
    const item=(id:string,days=24)=>{
      sqlite.prepare(`INSERT INTO orders(id,order_number,customer_id,customer_email,customer_phone,status,locale,policy_version,shipping_address_json,item_subtotal_paisa,delivery_charge_paisa,grand_total_paisa,payment_mode,payment_status,created_at,updated_at)
        VALUES(?,?,'customer','customer@local.hastabazaar.test','9800000000','delivered','en-NP','old-terms','{}',10000,0,10000,'cod','paid',1,1)`)
        .run('order-'+id,'ORDER-'+id);
      sqlite.prepare(`INSERT INTO order_items(id,order_id,product_id,seller_id,seller_name_snapshot,product_name_snapshot,
        sku_snapshot,unit_price_paisa,quantity,commission_bps,commission_paisa,line_total_paisa,created_at,fulfillment_status)
        VALUES (?,?,'cup','registered','Fixture Shop','Clay cup','CUP',10000,1,900,900,10000,1,'delivered')`).run(id,'order-'+id);
      sqlite.prepare(`INSERT INTO order_item_status_events(id,order_item_id,from_status,to_status,note,request_id,created_at)
        VALUES(?,?,'dispatched','delivered','Fixture delivery',?,?)`).run('delivery-'+id,id,'delivery-'+id,now-days*86400000);
    };
    const decide=(reviewId:string,action:'publish'|'reject'|'hide'='publish')=>moderateProductReview(db,{reviewId,actorId:'reviewer',action,
      requestId:action+'-'+reviewId,note:'Independent fixture decision',now:Date.now()});
    const submit=async(id:string,rating=1,days=24,consent=true)=>{
      item(id,days);
      const offer=await reviewOffer(db,'customer',id);
      if (consent) assert.ok(offer);
      return createProductReview(db,{userId:'customer',productId:'cup',orderItemId:id,rating,title:'',body:'',
        requestId:'submit-'+id,now:Date.now(),rewardOffer:consent?JSON.stringify(offer):undefined});
    };
    return {...f,db,install,rule,configure,item,submit,decide};
  } catch (error) { f.dispose();throw error; }
}
