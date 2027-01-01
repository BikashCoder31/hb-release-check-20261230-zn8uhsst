import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {createElement} from 'react';
import {renderToReadableStream, renderToStaticMarkup} from 'react-dom/server';
import {completeVersionFixture} from './helpers/complete-version-fixture';
import {productPublicationFixture} from './helpers/product-publication-fixture';
import {getProductPublicationReview, reviewProductPublication} from '../lib/products/publication';

declare global {var sellerPageDb:D1Database;var sellerPageUserId:string;var sellerPageElement:typeof createElement;}
globalThis.sellerPageElement=createElement;
registerHooks({resolve(specifier,context,next){
 if(specifier.endsWith('.css'))return{url:'data:text/javascript,export default {}',shortCircuit:true};
 if(specifier==='cloudflare:workers')return{url:'data:text/javascript,export const env={get DB(){return globalThis.sellerPageDb}}',shortCircuit:true};
 if(specifier==='@/app/auth')return{url:'data:text/javascript,export async function getAuthenticatedUser(){return{userId:globalThis.sellerPageUserId}};export async function requireAuthenticatedUser(){return{userId:globalThis.sellerPageUserId}};export function signInPath(path){return "/sign-in?returnTo="+encodeURIComponent(path)};export function signOutPath(path="/"){return "/sign-out?returnTo="+encodeURIComponent(path)}',shortCircuit:true};
 if(specifier==='next/link')return{url:'data:text/javascript,export default function Link({children,prefetch,scroll,...props}){return globalThis.sellerPageElement("a",props,children)}',shortCircuit:true};
 if(specifier==='next/image')return{url:'data:text/javascript,export default function Image({fill,priority,unoptimized,...props}){return globalThis.sellerPageElement("img",props)}',shortCircuit:true};
 if(specifier==='next/navigation')return{url:'data:text/javascript,export function redirect(url){throw new Error("Fixture redirect: "+url)};export function notFound(){throw new Error("Fixture not found")};export function useRouter(){return{refresh(){}}};export function usePathname(){return "/seller"};export function useSearchParams(){return new URLSearchParams()}',shortCircuit:true};
 return next(specifier,context);
}});

void test('both Seller Studio menus and the shopping account show security options for the current login roles', async t => {
  const f = await completeVersionFixture();
  t.after(() => f.dispose());
  globalThis.sellerPageDb = f.db;
  globalThis.sellerPageUserId = 'maker-security-subject';
  f.sqlite.prepare('UPDATE users SET auth_subject=? WHERE id=?').run(globalThis.sellerPageUserId, f.roles.maker);
  f.sqlite.exec("UPDATE seller_participation_profiles SET application_stage='approved_for_activation' WHERE seller_id='maker'");
  const { default: SellerLayout } = await import('../app/seller/layout');
  const { default: AccountSecurity } = await import('../app/account/security/page');
  const { securitySignInDestination } = await import('../lib/auth/sign-in-destination');
  const originalRoles = f.sqlite.prepare('SELECT role FROM user_roles WHERE user_id=?');
  const before = originalRoles.all(f.roles.maker);
  assert.deepEqual(before.map(row => row.role), ['customer']);
  const checkLinks = async (privileged: boolean) => {
    assert.equal(await securitySignInDestination(f.db, f.roles.maker, '/seller'),
      privileged ? '/auth/continue?return_to=%2Fseller' : '/seller', 'mailbox sign-in still checks the second factor');
    const studio = renderToStaticMarkup(await SellerLayout({ children: null }));
    const links = [...studio.matchAll(/<a [^>]*href="([^"]+)"[^>]*>(?:(?!<\/a>)[\s\S])*?Account security(?:(?!<\/a>)[\s\S])*?<\/a>/g)];
    const expected = privileged ? '/security?return_to=%2Fseller' : '/account/security';
    assert.deepEqual(links.map(link => link[1]), [expected, expected], 'desktop and mobile security destinations');
    const settings = renderToStaticMarkup(await AccountSecurity());
    assert.match(settings, /Reset password/);
    assert.match(settings, /Verify email/);
    assert.equal(settings.includes('href="/security"'), privileged);
    assert.equal(settings.includes('Open security'), privileged);
  };
  await checkLinks(false);
  assert.deepEqual(originalRoles.all(f.roles.maker), before, 'viewing security must not grant a seller role');
  for (const role of ['seller', 'admin', 'super_admin']) {
    f.sqlite.prepare('INSERT INTO user_roles(user_id,role,assigned_at) VALUES(?,?,?)').run(f.roles.maker, role, f.now);
    await checkLinks(true);
    f.sqlite.prepare('DELETE FROM user_roles WHERE user_id=? AND role=?').run(f.roles.maker, role);
  }
  await checkLinks(false);
});

void test('the seller menu verifies the current owner, scopes optional links and never returns evidence', async t => {
  const f = await completeVersionFixture(Date.now());
  t.after(() => f.dispose());
  globalThis.sellerPageDb = f.db;
  const { GET } = await import('../app/api/seller/account-menu/route');
  const { default: SellerLayout } = await import('../app/seller/layout');
  const { readControl } = await import('../lib/control-centre/access');
  const { saveControl } = await import('../lib/control-centre/management');
  const { initialRule } = await import('../lib/control-centre/features');
  const { ACTOR_INTENT_HEADER } = await import('../lib/http/actor-intent');
  const get = (actor:string, shop:string) => GET(new Request('https://shop.test/api/seller/account-menu', {
    headers: { [ACTOR_INTENT_HEADER]:actor, 'X-Hastabazaar-Shop':shop },
  }));
  const read = async (actor:string, shop:string) => {
    const res = await get(actor, shop);
    assert.equal(res.status,200);
    assert.match(res.headers.get('Cache-Control')!, /private, no-store/);
    const data = await res.json() as { menu: import('../lib/sellers/account-menu').SellerMenu | null };
    assert.doesNotMatch(JSON.stringify(data),/FIX-BANK|@local|accountNumber|originalName|reviewReason|subjectId|sellerId|userId|documentId|revision/i);
    return data.menu;
  };
  const save = async (key:'sellerAccountMenu'|'staffShortcuts'|'bankReminders',rule:Record<string,unknown>) => {
    const {setting} = await readControl(f.db,key);
    await saveControl(f.db,f.roles.superAdmin,{key,revision:setting.revision,starts:null,currentStart:null,
      reason:'Check seller account shortcuts',rule:{...initialRule(key),...rule}});
  };
  globalThis.sellerPageUserId = f.roles.customer;
  assert.equal((await get(f.roles.customer,'registered')).status,403);
  globalThis.sellerPageUserId = f.roles.registered;
  assert.equal((await get(f.roles.maker,'maker')).status,409);
  assert.equal((await get(f.roles.registered,'maker')).status,409);
  const registered = await read(f.roles.registered,'registered');
  assert.equal(registered?.edit,'profile');
  assert.equal(registered?.staff,null);
  assert.equal(registered?.view,'public');
  assert.notEqual(registered?.status,'Shop open', 'A public page alone does not mean a shop takes orders');
  assert.equal(registered?.bank,true);
  assert.deepEqual(await read(f.roles.registered,'registered'),registered);
  f.sqlite.prepare("INSERT INTO user_roles(user_id,role,assigned_at) VALUES(?,'admin',1)").run(f.roles.registered);
  assert.equal((await read(f.roles.registered,'registered'))?.staff,'Admin dashboard');
  await save('staffShortcuts',{mode:'paused'});
  assert.equal((await read(f.roles.registered,'registered'))?.staff,null);
  await save('sellerAccountMenu',{mode:'selected',shops:['maker'],sellerMenu:['bank','documents','hints']});
  assert.equal(await read(f.roles.registered,'registered'),null);
  const simple=renderToStaticMarkup(await SellerLayout({children:null}));
  assert.doesNotMatch(simple,/studio-account-trigger/);
  assert.match(simple,/Account security/);
  assert.match(simple,/Sign out/);
  f.sqlite.prepare('UPDATE users SET auth_subject=? WHERE id=?').run('maker-owner',f.roles.maker);
  f.sqlite.exec("UPDATE seller_participation_profiles SET application_stage='approved_for_activation' WHERE seller_id='maker'");
  globalThis.sellerPageUserId='maker-owner';
  f.sqlite.exec("UPDATE seller_profiles SET status='under_review' WHERE id='maker'");
  const limited = await read(f.roles.maker,'maker');
  assert.ok(limited);
  assert.equal(limited.edit,null);
  assert.equal(limited.view,null);
  assert.equal(limited.help,false);
  assert.equal(limited.shopping,false);
  assert.equal(limited.documents,true);
  assert.equal(limited.fixes,0);
  const rejected = f.sqlite.prepare("UPDATE seller_documents SET status='rejected' WHERE seller_id='maker' AND kind='representative_identity'").run();
  assert.ok(rejected.changes);
  assert.equal((await read(f.roles.maker,'maker'))?.fixes,1);
  await save('sellerAccountMenu',{mode:'selected',shops:['maker'],sellerMenu:['documents']});
  assert.equal((await read(f.roles.maker,'maker'))?.fixes,0);
  await save('sellerAccountMenu',{mode:'on'});
  const maker = await read(f.roles.maker,'maker');
  assert.equal(maker?.edit,'profile');
  assert.equal(maker?.bank,true);
  assert.notEqual(maker?.status,'Under review');
  await save('sellerAccountMenu',{mode:'paused'});
  assert.equal(await read(f.roles.maker,'maker'),null);
});

void test('a Super Admin pause reaches the account settings page without hiding two-step management or recovery', async t => {
  const f = await completeVersionFixture(Date.now());
  t.after(() => f.dispose());
  globalThis.sellerPageDb = f.db;
  for (const id of [f.roles.registered, f.roles.staff, f.roles.superAdmin]) {
    f.sqlite.prepare("INSERT OR IGNORE INTO user_roles(user_id,role,assigned_at) VALUES(?,'customer',?)").run(id, f.now);
  }
  const { default: AccountSecurity } = await import('../app/account/security/page');
  const { readControl } = await import('../lib/control-centre/access');
  const { saveControl } = await import('../lib/control-centre/management');
  const change = async (mode: 'paused' | 'on') => {
    const { setting } = await readControl(f.db, 'twoStepSetup');
    await saveControl(f.db, f.roles.superAdmin, {
      key: 'twoStepSetup', revision: setting.revision, currentStart: null,
      starts: null, reason: 'Check optional setup from account settings',
      rule: { mode, shops: [], checks: [] },
    });
  };
  for (const mode of ['paused', 'on'] as const) {
    await change(mode);
    for (const id of [f.roles.customer, f.roles.registered, f.roles.staff, f.roles.superAdmin]) {
      globalThis.sellerPageUserId = id;
      const html = renderToStaticMarkup(await AccountSecurity());
      assert.equal(html.includes('New optional setups are on hold'), mode === 'paused', id);
      assert.equal(html.includes('Use a code from your phone'), mode === 'on' && id === f.roles.customer, id);
      assert.ok(html.includes(id === f.roles.customer ? 'href="/security?return_to=%2Faccount%2Fsecurity"' : 'href="/security"'), id);
      assert.match(html, /Reset password/);
    }
  }
});

async function liveSellerPageFixture() {
 const f=await productPublicationFixture('',Date.now()-60_000,true);
 try {
  const review=await getProductPublicationReview(f.db,'reviewer',f.sent.caseId);
  await reviewProductPublication(f.db,{
   actorId:'reviewer',requestId:'workspace-page-publish',expectedRevision:String(review.revision),now:Date.now(),
  },{
   caseId:f.sent.caseId,versionId:review.candidate.versionId,expectedCaseRevision:String(review.caseRevision),
   action:'approve_and_publish',reason:'Publish the reviewed fictional listing for the live Today branch.',
   checks:{sameItem:true,accurateCover:true,eligibilityEvidence:[]},
  });
  return f;
 } catch(error) {
  f.dispose();
  throw error;
 }
}

void test('live Seller Home, Requests and Finance mount one original payout identity and truthful native destination',async()=>{
 const f=await liveSellerPageFixture();try{globalThis.sellerPageDb=f.db;globalThis.sellerPageUserId='registered-owner';
  const home=await import('../app/seller/page'),requests=await import('../app/seller/requests/page'),finance=await import('../app/seller/finance/page');
  const homeHtml=renderToStaticMarkup(await home.default()),requestHtml=renderToStaticMarkup(await requests.default({searchParams:Promise.resolve({view:'all'})})),financeHtml=renderToStaticMarkup(await finance.default());
  for(const html of [homeHtml,requestHtml]){assert.match(html,/legacy-payout/);assert.match(html,/href="\/seller\/finance#payout-request-legacy-payout"/);assert.doesNotMatch(html,/private_reason|processingNote|evidence_reference/);}
  assert.match(homeHtml,/With Hastabazaar/);assert.match(homeHtml,/Do these next/);assert.match(requestHtml,/Waiting for Hastabazaar/);assert.match(requestHtml,/Current work/);assert.match(requestHtml,/All records/);assert.match(financeHtml,/id="payout-request-legacy-payout"/);
 }finally{f.dispose();}
});

for (const [view, fixture, privateRead] of [
 ['Live Today',liveSellerPageFixture,'ORDER BY quantity, products.updated_at DESC LIMIT 4'],
 ['Getting started',completeVersionFixture,'WITH milestones AS ('],
] as const) {
 void test(view+' rejects an offboard during its private product read',async()=>{
  const f=await fixture();try{globalThis.sellerPageUserId='registered-owner';let changed=false;const db=Object.create(f.db)as D1Database;
   db.prepare=(sql:string)=>{if(!changed&&sql.includes(privateRead)){changed=true;f.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='registered-owner'").run();}return f.db.prepare(sql);};globalThis.sellerPageDb=db;
   const home=await import('../app/seller/page');await assert.rejects(home.default(),/access|changed|owner|viewer/i);assert.equal(changed,true);
  }finally{f.dispose();}
 });
}

void test('Earnings terms show the saved payout weekday and the next eligible run', async () => {
 const f = await completeVersionFixture(Date.now());
 try {
  globalThis.sellerPageDb = f.db;
  globalThis.sellerPageUserId = 'registered-owner';
  const publish = f.sqlite.prepare(`INSERT INTO business_setting_versions
    (id, setting_key, version, value_json, status, revision, change_control, effective_from, reason, created_by, created_at, last_request_id)
    VALUES (?, ?, 1, ?, 'published', 1, 'controlled', 1, 'Disposable payout schedule', 'reviewer', 1, ?)`);
  publish.run('earnings-weekday', 'payout_processing_weekday', JSON.stringify('thursday'), 'earnings-weekday');
  publish.run('earnings-cutoff', 'payout_cutoff_local_time', JSON.stringify('16:00'), 'earnings-cutoff');

  const finance = await import('../app/seller/finance/page');
  const html = renderToStaticMarkup(await finance.default());
  const terms = html.match(/<section[^>]*aria-labelledby="earning-example"[^>]*>.*?<\/section>/)?.[0];
  assert.ok(terms);
  assert.match(terms, /Payouts are sent every Thursday\./);
  assert.match(terms, /The next run for eligible payouts is <strong>Thursday \d{1,2} [A-Z][a-z]{2,3} \d{4}<\/strong>/);

  const { readEarningsOverview } = await import('../app/seller/finance/overview-data');
  const [beforeCutoff, atCutoff] = await Promise.all([
   readEarningsOverview(f.db, 'registered', 'registered-owner', Date.parse('2026-11-19T15:59:00+05:45')),
   readEarningsOverview(f.db, 'registered', 'registered-owner', Date.parse('2026-11-19T16:00:00+05:45')),
  ]);
  assert.equal(beforeCutoff.payoutCalendar.runDay, 'Thursday 19 Nov 2026');
  assert.equal(atCutoff.payoutCalendar.runDay, 'Thursday 26 Nov 2026');
 } finally {
  f.dispose();
 }
});

void test('live Today shows the released order, payout status and remaining offer stock together', async () => {
 const { actionableOrderFixture } = await import('./helpers/order-response-fixture');
 const { sellerTaskTimestamp } = await import('../lib/seller/task-presentation');
 const f = await actionableOrderFixture({ secondOffer: true });
 try {
  assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''));
  globalThis.sellerPageDb = f.db;
  globalThis.sellerPageUserId = 'registered-owner';
  const { default: Today } = await import('../app/seller/page');
  const { default: SellerLayout } = await import('../app/seller/layout');
  const today = await Today();
  const html = renderToStaticMarkup(today);
  const fullPage = renderToStaticMarkup(await SellerLayout({ children: today }));
  assert.equal(fullPage.match(/id="selling-fee-terms"/g)?.length, 1);
  assert.equal(fullPage.match(/id="seller-agreement"/g)?.length, 1);
  assert.match(html, /Start preparing/);
  const { getSellerCenterAccess } = await import('../lib/db/repositories/seller-center-access');
  const { SellerOrderDetail } = await import('../app/seller/orders/order-detail');
  const seller = await getSellerCenterAccess(f.db, 'registered-owner');
  assert.ok(seller);
  const detail = renderToStaticMarkup(await SellerOrderDetail({ db: f.db, seller, id: f.orderId }));
  assert.match(detail, /Packing details/);
  assert.match(detail, /Pack securely/);
  assert.match(detail, /estimated arrival/);
  assert.ok(html.includes('Released for preparation ' + sellerTaskTimestamp(f.releasedAt)));
  assert.ok(html.includes('href="/seller/orders/' + f.orderId + '"'));
  assert.doesNotMatch(html, /Due .*Nepal time|accept within 24 hours/i);
  assert.match(html, /Payout requested/);
  assert.match(html, /Running low/);
  assert.match(html, /5 left/);
  assert.ok(html.includes('href="/seller/products/' + f.productId + '/availability"'));
  f.sqlite.exec(`UPDATE payout_requests SET status='rejected' WHERE id='legacy-payout';
    INSERT INTO seller_ledger_entries(id,seller_id,type,amount_paisa,available_at,description,created_at)
    VALUES ('today-ready','registered','sale',135000,1,'Fictional cleared sale',1)`);
  const balance = renderToStaticMarkup(await Today());
  assert.match(balance, /1,350\.00/);
  assert.doesNotMatch(balance, /Payout requested/);
  assert.match(balance, /Check Earnings before requesting a payout/);
  assert.doesNotMatch(balance, /Available for payout/);

  const { sellerBankState, submitSellerBankDetails, reviewSellerBankDetails } = await import('../lib/sellers/bank-details');
  f.sqlite.prepare("UPDATE seller_profiles SET payout_account_reference=NULL WHERE id='registered'").run();
  const state = await sellerBankState(f.db, 'registered');
  await submitSellerBankDetails(f.db, {
    sellerId: 'registered', actorId: 'registered-owner', revision: state.revision, now: Date.now(),
    details: { payoutBeneficiary: 'Fictional Registered Company', bankName: 'Fictional Bank',
      bankBranch: 'Fictional branch', bankAccountNumber: 'TEST-TODAY-ACCOUNT' },
    document: { id: 'today-bank', kind: 'bank_verification', objectKey: 'private/seller-documents/registered/today-bank',
      originalName: 'company-bank.png', mimeType: 'image/png', sizeBytes: 20 }
  });
  const pending = await sellerBankState(f.db, 'registered');
  await reviewSellerBankDetails(f.db, {
    sellerId: 'registered', actorId: 'reviewer', revision: pending.revision, reference: 'FICTIONAL-TODAY-ACCOUNT',
    reason: 'Independent review of fictional bank evidence for this seller dashboard test.',
    ownershipBasis: 'same_legal_entity', identityEvidenceConfirmed: true, releaseBankHold: true,
    commandId: 'today-bank-review', now: Date.now()
  });
  const eligible = renderToStaticMarkup(await Today());
  assert.match(eligible, /Available for payout[\s\S]*1,350\.00/);
  assert.doesNotMatch(eligible, /TEST-TODAY-ACCOUNT|Check Earnings before requesting a payout|Payout requested/);
  assert.match(eligible, /Start preparing/);
  assert.match(eligible, /5 left/);
 } finally { f.dispose(); }
});

void test('approved shops still see their shipping order, both histories and the returns workspace', async () => {
 const { actionableOrderFixture } = await import('./helpers/order-response-fixture');
 const f = await actionableOrderFixture();
 try {
  globalThis.sellerPageDb = f.db;
  globalThis.sellerPageUserId = 'registered-owner';
  const { default: shipping } = await import('../app/seller/shipping/page');
  const { default: cases } = await import('../app/seller/cases/page');
  const pickups = renderToStaticMarkup(await shipping());
  assert.ok(pickups.includes('value="' + f.orderId + '"'));
  assert.match(pickups, /data-form-id="seller.shipping-request"/);
  for (const kind of ['shipping-action', 'shipping-request']) {
   assert.ok(pickups.includes('href="/seller/form-history?kind=' + kind + '"'));
  }
  const returns = renderToStaticMarkup(await cases({ searchParams: Promise.resolve({}) }));
  assert.match(returns, /aria-label="Return requests"/);
  assert.match(returns, /Complaints/);
  assert.doesNotMatch(returns + pickups, /Continue registration|Check shop progress/);
 } finally { f.dispose(); }
});

void test('gift order contacts stay with staff and dispatch through seller preparation and pickup', async () => {
  const { actionableOrderFixture } = await import('./helpers/order-response-fixture');
  const { installOrderAutomationTables } = await import('./helpers/automatic-order-fixture');
  const { getOperationsOrderDetail, getSellerOrderDetail, transitionSellerFulfillment } =
    await import('../lib/db/repositories/fulfillment');
  const { readCourierBookingDetails } = await import('../app/admin/orders/dispatch/read-courier-details');
  const { readSellerOrderQueue, isSellerOrderTurn } = await import('../app/seller/orders/order-queue');
  const { default: Detail } = await import('../app/seller/orders/[id]/page');
  const { default: Orders } = await import('../app/seller/orders/page');
  const f = await actionableOrderFixture({ secondOffer: true });
  try {
    globalThis.sellerPageDb = f.db;
    globalThis.sellerPageUserId = 'registered-owner';
    installOrderAutomationTables(f.sqlite);
    const { db, orderId } = f;
    const sellerId = String(f.rows[0].sellerId);
    const buyerPhone = '9810073601', recipientPhone = '9810073602', shopPhone = '9810073603';
    const buyerEmail = 'private-payer@local.hastabazaar.test', recipientEmail = 'private-gift@local.hastabazaar.test';
    const address = {
      recipientName: 'Private Gift Receiver', phone: recipientPhone, province: 'Bagmati', district: 'Lalitpur',
      municipality: 'Private Municipality', ward: '77', locality: 'Private Side Street', landmark: 'Private Yellow Gate',
      postalCode: '98765', deliveryNotes: 'Private Door Instructions', latitude: 27.612345, longitude: 85.312345,
    };
    f.sqlite.prepare(`UPDATE orders SET customer_phone=?, customer_email=?, delivery_for='other',
      recipient_email=?, shipping_address_json=? WHERE id=?`)
      .run(buyerPhone, buyerEmail, recipientEmail, JSON.stringify(address), orderId);
    f.sqlite.prepare('UPDATE seller_profiles SET support_phone=? WHERE id=?').run(shopPhone, sellerId);
    f.sqlite.prepare(`INSERT INTO order_status_events(id,order_id,to_status,note,created_at)
      VALUES ('contact-history',?,'confirmed','Private confirmation note',?)`).run(orderId, f.releasedAt);
    f.sqlite.prepare(`INSERT INTO shipment_events(id,shipment_id,provider_event_id,status,location,note,occurred_at,received_at)
      SELECT 'shipment-history',id,'fixture-event',status,'Private Depot','Private courier note',?,?
      FROM shipments WHERE order_id=?`).run(f.releasedAt, f.releasedAt, orderId);

    const staff = await getOperationsOrderDetail(db, orderId);
    assert.ok(staff);
    assert.equal(staff.customerPhone, buyerPhone);
    assert.equal(staff.customerEmail, buyerEmail);
    assert.deepEqual(staff.address, address);
    assert.ok(staff.history.some(event => event.note === 'Private confirmation note'));
    assert.ok(staff.shipmentHistory.some(event => event.note === 'Private courier note'));
    assert.equal(await getSellerOrderDetail(db, orderId, 'another-shop'), null);
    assert.deepEqual(await readSellerOrderQueue(db, 'another-shop'), []);

    const privateValues = [buyerPhone, recipientPhone, buyerEmail, recipientEmail, address.recipientName,
      address.municipality, address.locality, address.landmark, address.deliveryNotes, address.latitude, address.longitude,
      'Private confirmation note', 'Private Depot', 'Private courier note'];
    const ordersPage = async (status: string, q: string) => {
      const stream = await renderToReadableStream(await Orders({ searchParams: Promise.resolve({ status, q }) }));
      await stream.allReady;
      return new Response(stream).text();
    };
    const checkSeller = async (stage: 'confirmed' | 'packing' | 'ready_for_pickup') => {
      const detail = await getSellerOrderDetail(db, orderId, sellerId);
      const row = (await readSellerOrderQueue(db, sellerId)).find(order => order.id === orderId);
      assert.ok(detail && row);
      for (const data of [detail, row]) {
        for (const key of ['customerPhone', 'customerEmail', 'recipientEmail', 'address', 'addressJson', 'history', 'shipmentHistory']) {
          assert.equal(Object.hasOwn(data, key), false, key);
        }
        assert.equal(data.district, address.district);
        assert.equal(data.items.length, 2);
      }
      assert.equal(isSellerOrderTurn(row, stage), stage !== 'ready_for_pickup');
      assert.ok(detail.items.every(item => item.fulfillmentStatus === stage));
      const list = await ordersPage(stage, stage === 'confirmed' ? row.orderNumber : row.items[0].name);
      assert.ok(list.includes('order=' + orderId + '&amp;q='));
      assert.match(list, /id="order-details"/);
      const page = renderToStaticMarkup(await Detail({ params: Promise.resolve({ id: orderId }) }));
      for (const html of [list, page]) {
        assert.ok(html.includes(staff.orderNumber));
        assert.ok(html.includes(address.district));
        assert.doesNotMatch(html, /Customer phone|href="(?:tel|mailto):/i);
      }
      for (const output of [JSON.stringify(detail), JSON.stringify(row), list, page]) {
        for (const value of privateValues) assert.ok(!output.includes(String(value)), 'Seller saw ' + value);
      }
      return page;
    };

    assert.match(await checkSeller('confirmed'), /Start preparing/);
    const search = await ordersPage('confirmed', address.recipientName);
    assert.match(search, /No matching orders/);
    assert.ok(!search.includes(staff.orderNumber));
    const prepare = { orderId, sellerId, actorId: 'registered-owner', itemIds: f.rows.map(row => String(row.id)),
      note: 'Prepare the two selected items.', now: f.releasedAt };
    await transitionSellerFulfillment(db, { ...prepare, action: 'start_packing', requestId: 'gift-pack' });
    assert.match(await checkSeller('packing'), /Mark ready for pickup/);
    await transitionSellerFulfillment(db, { ...prepare, action: 'ready_for_pickup', packedParcelWeightGrams: 750, requestId: 'gift-ready' });
    assert.match(await checkSeller('ready_for_pickup'), /Keep the parcel ready/);
    const [parcel] = await readCourierBookingDetails(db, [{ orderId, sellerId, version: null, jobId: null }]);
    assert.equal(parcel.receiver, address.recipientName);
    assert.equal(parcel.phone, recipientPhone);
    assert.equal(parcel.sellerPhone, shopPhone);
    assert.ok(parcel.address.includes(address.landmark));
    assert.equal(parcel.packedWeightGrams, 750);
    assert.ok(!JSON.stringify(parcel).includes(buyerPhone));
  } finally { f.dispose(); }
});

void test('historical seller orders only return a recognized delivery district', async () => {
  const { actionableOrderFixture } = await import('./helpers/order-response-fixture');
  const { getSellerOrderDetail } = await import('../lib/db/repositories/fulfillment');
  const { readSellerOrderQueue } = await import('../app/seller/orders/order-queue');
  const f = await actionableOrderFixture();
  try {
    const sellerId = String(f.rows[0].sellerId);
    const save = f.sqlite.prepare('UPDATE orders SET shipping_address_json=? WHERE id=?');
    for (const [json, expected] of [
      ['{"district":"Kavre","locality":"Secret Street"}', 'Kavrepalanchok'],
      ['{"district":"Lalitpur 9810073602"}', null],
      ['{"district":{"phone":"9810073602"}}', null],
      ['{"phone":"9810073602"}', null],
      ['{"district":"9810073602"', null],
    ] as const) {
      save.run(json, f.orderId);
      const detail = await getSellerOrderDetail(f.db, f.orderId, sellerId);
      const row = (await readSellerOrderQueue(f.db, sellerId)).find(order => order.id === f.orderId);
      assert.ok(detail && row);
      for (const data of [detail, row]) {
        assert.equal(data.district, expected);
        assert.doesNotMatch(JSON.stringify(data), /9810073602|Secret Street/);
      }
    }
  } finally { f.dispose(); }
});

void test('seller order tabs follow individual item stages and retain the bookmarked detail', async () => {
 const { actionableOrderFixture } = await import('./helpers/order-response-fixture');
 const fixture = await actionableOrderFixture({ secondOffer: true });
 try {
  globalThis.sellerPageDb = fixture.db;
  globalThis.sellerPageUserId = 'registered-owner';
  const confirmed = String(fixture.rows[0].id), packing = String(fixture.rows[1].id);
  fixture.sqlite.prepare("UPDATE order_items SET fulfillment_status='packing' WHERE id=?").run(packing);
  const { readSellerOrderQueue, isSellerOrderTurn } = await import('../app/seller/orders/order-queue');
  const rows = await readSellerOrderQueue(fixture.db, String(fixture.rows[0].sellerId));
  const order = rows.find(row => row.id === fixture.orderId);
  assert.ok(order);
  assert.equal(order.sellerStatus, 'mixed');
  assert.ok(order.items.some(item => item.id === confirmed && item.status === 'confirmed'));
  assert.ok(order.items.some(item => item.id === packing && item.status === 'packing'));
  assert.equal(isSellerOrderTurn(order, 'confirmed'), true);
  assert.equal(isSellerOrderTurn(order, 'packing'), true);
  const Detail = (await import('../app/seller/orders/[id]/page')).default;
  const html = renderToStaticMarkup(await Detail({ params: Promise.resolve({ id: fixture.orderId }) }));
  assert.match(html, /Your turn: mark ready for pickup/);
  assert.match(html, /Mark ready for pickup/);
  assert.match(html, /Running late\?/);
  assert.match(html, /You receive/);
  assert.doesNotMatch(html, /accept within 24 hours/i);
 } finally {
  fixture.dispose();
 }
});

void test('managed order list and detail use the saved share, fee and hold for the seller who owns the order', async () => {
  const { deliveredLiveFinancialFixture } = await import('./helpers/live-financial-lifecycle-fixture');
  const { getSellerCenterAccess } = await import('../lib/db/repositories/seller-center-access');
  const { readOrderShares } = await import('../lib/seller/order-shares');
  const { readSellerOrderQueue } = await import('../app/seller/orders/order-queue');
  const { SellerOrderDetail } = await import('../app/seller/orders/order-detail');
  const { SellerOrderList } = await import('../components/seller/seller-order-list');
  const { sellerMoney } = await import('../lib/seller/presentation');
  const f = await deliveredLiveFinancialFixture(7, true);
  try {
    const subject = f.sqlite.prepare('SELECT u.auth_subject subject FROM users u JOIN seller_profiles s ON s.user_id=u.id WHERE s.id=?').get(f.sellerId);
    const seller = await getSellerCenterAccess(f.db, String(subject?.subject));
    assert.ok(seller);
    const expected = f.sqlite.prepare('SELECT maker_entitlement_paisa share, platform_retained_paisa fee, platform_retention_bps rate FROM managed_commercial_snapshots WHERE order_item_id=?').get(f.orderItemId);
    assert.ok(expected && Number(expected.fee) > 0);
    assert.equal((await readOrderShares(f.db, 'another-shop', [f.orderItemId])).size, 0);
    const order = (await readSellerOrderQueue(f.db, f.sellerId)).find(row => row.id === f.orderId);
    assert.ok(order);
    assert.equal(order.items[0].expectedPaisa, expected.share);
    const list = renderToStaticMarkup(createElement(SellerOrderList, { orders: [order], stage: 'delivered', search: '' }));
    const detail = renderToStaticMarkup(await SellerOrderDetail({ db: f.db, seller, id: f.orderId, stage: 'delivered' }));
    for (const screen of [list, detail]) {
      assert.match(screen, /Your share/);
      assert.ok(screen.includes(sellerMoney(Number(expected.share))));
    }
    assert.ok(detail.includes(sellerMoney(Number(expected.fee))));
    assert.ok(detail.includes('Selling fee (' + Number(expected.rate) / 100 + '%)'));
    assert.match(detail, /On hold until .*Nepal time/);
    assert.match(detail, /Order progress .*Nepal time/);
    assert.match(detail, /Cash collected/);
    assert.match(detail, /Items and delivery/);
    assert.match(detail, /Delivery charge/);
    assert.match(detail, /Preparation started/);
    assert.doesNotMatch(detail, /Start preparing|Pack securely|Packing details|estimated arrival|Shipment pending|0% recorded commission/i);
  } finally { f.dispose(); }
});

void test('a returned managed order shows the posted refund once on the list and detail, without changing the original agreement', async () => {
  const { deliveredLiveFinancialFixture, refundActualLiveOrder } = await import('./helpers/live-financial-lifecycle-fixture');
  const { getSellerCenterAccess } = await import('../lib/db/repositories/seller-center-access');
  const { readSellerOrderQueue } = await import('../app/seller/orders/order-queue');
  const { SellerOrderDetail } = await import('../app/seller/orders/order-detail');
  const { SellerOrderList } = await import('../components/seller/seller-order-list');
  const { sellerMoney } = await import('../lib/seller/presentation');
  const f = await deliveredLiveFinancialFixture(7, true);
  try {
    const subject = f.sqlite.prepare('SELECT u.auth_subject subject FROM users u JOIN seller_profiles s ON s.user_id=u.id WHERE s.id=?').get(f.sellerId);
    const seller = await getSellerCenterAccess(f.db, String(subject?.subject));
    assert.ok(seller);
    const load = async () => (await readSellerOrderQueue(f.db, f.sellerId)).find(row => row.id === f.orderId)!;
    const before = (await load()).items[0].expectedPaisa;
    assert.ok(before && before > 0);
    const result = await refundActualLiveOrder(f);
    const posted = f.sqlite.prepare("SELECT SUM(amount_paisa) AS delta,COUNT(*) AS n FROM managed_settlement_entries WHERE refund_id=? AND type='refund_adjustment'").get(result.refundId);
    assert.equal(posted?.n, 1);
    assert.equal(posted.delta, -before);
    const order = await load();
    assert.equal(order.items[0].expectedPaisa, 0);
    const list = renderToStaticMarkup(createElement(SellerOrderList, { orders: [order], stage: 'delivered', search: '' }));
    const detail = renderToStaticMarkup(await SellerOrderDetail({ db: f.db, seller, id: f.orderId, stage: 'delivered' }));
    for (const html of [list, detail]) {
      assert.ok(html.includes(sellerMoney(0)));
      assert.match(html, /[Aa]fter refund/);
    }
    assert.ok(detail.includes(sellerMoney(before)));
    assert.doesNotMatch(detail, /On hold until/);
    assert.equal(f.sqlite.prepare('SELECT maker_entitlement_paisa AS original FROM managed_commercial_snapshots WHERE order_item_id=?').get(f.orderItemId)?.original, before);
  } finally { f.dispose(); }
});

void test('Seller Studio and the staff product view reflect shop breaks and site-wide order pauses', async t => {
  const { publishedOfferFixture } = await import('./helpers/public-offer-fixture');
  const { saveShopHoliday } = await import('../lib/sellers/holiday-mode');
  const { getProductAvailability } = await import('../lib/products/availability');
  const { getSellerChecklist } = await import('../lib/sellers/shop-checklist');
  const { saveControl } = await import('../lib/control-centre/management');
  const f = await publishedOfferFixture();
  t.after(() => f.dispose());
  assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''));
  globalThis.sellerPageDb = f.db;
  globalThis.sellerPageUserId = 'registered-owner';
  const owner = { sellerId: 'registered', userId: 'registered-owner', authSubject: 'registered-owner' };
  const { default: Products } = await import('../app/seller/products/page');
  const { default: Today } = await import('../app/seller/page');
  const products = async () => renderToStaticMarkup(await Products({ searchParams: Promise.resolve({}) }));
  const stock = () => getProductAvailability(f.db, owner.userId, f.productId);
  const checklist = () => getSellerChecklist(f.db, owner.sellerId, { ownerId: owner.userId, audience: 'seller', now: Date.now() });
  assert.equal((await stock()).canOrder, true);
  assert.match(await products(), /Ready to order/);
  const before = await checklist();
  assert.equal(before.canSell, true);
  const breakState = await saveShopHoliday(f.db, owner, { sellerId: owner.sellerId, revision: null, paused: true });
  const paused = await products();
  assert.match(paused, /Holiday Mode/);
  assert.doesNotMatch(paused, /Ready to order|Customers can buy it/);
  assert.match(paused, /href="\/seller\/profile#holiday-heading"/);
  assert.match(renderToStaticMarkup(await Today()), /Manage your break/);
  const held = await stock();
  assert.equal(held.canOrder, false);
  assert.equal(held.visible, true);
  assert.ok(held.orderBlockers.some(item => item.sourceId === 'holiday'));
  const review = await getProductPublicationReview(f.db, 'reviewer', f.sent.caseId);
  assert.equal(review.presentation.orders, false);
  assert.equal(review.presentation.listing?.canOrder, false);
  const away = await checklist();
  assert.equal(away.canSell, false);
  assert.equal(away.canPay, before.canPay);
  assert.equal(away.onboarding.steps.find(item => item.id === 'orders')?.status, 'On hold');
  await saveShopHoliday(f.db, owner, { sellerId: owner.sellerId, revision: breakState.revision, paused: false });
  assert.equal((await stock()).canOrder, true);
  assert.match(await products(), /Ready to order/);
  await saveControl(f.db, 'reviewer', { key: 'orders', revision: null, currentStart: null, starts: null,
    rule: { mode: 'paused', shops: [], checks: [] }, reason: 'Check the effect of a pause across all shops.' });
  assert.match(await products(), /New orders paused/);
  assert.equal((await stock()).canOrder, false);
  assert.equal((await checklist()).canSell, false);
});

void test('Seller Studio separates private drafts, category reviews and staff help even when new requests are paused', async t => {
  const { productPublicationDraftFixture } = await import('./helpers/product-publication-fixture');
  const { saveProductWorkspace, submitProductIntake, triageProductIntake } = await import('../lib/products/intake-workspace');
  const { saveControl } = await import('../lib/control-centre/management');
  const f = await productPublicationDraftFixture('', Date.now() - 60_000, true);
  t.after(() => f.dispose());
  globalThis.sellerPageDb = f.db;
  globalThis.sellerPageUserId = 'registered-owner';
  const { default: Products } = await import('../app/seller/products/page');
  const { default: Intakes } = await import('../app/seller/products/intakes/page');
  const products = async (status: string) => renderToStaticMarkup(await Products({ searchParams: Promise.resolve({ status }) }));
  const help = async () => renderToStaticMarkup(await Intakes({ searchParams: Promise.resolve({ view: 'help' }) }));
  const draft = await saveProductWorkspace(f.db, { ...f.ctx, requestId: 'ask-about-handmade-cup' }, {
    draftId: null, sellerId: 'registered', categoryId: null, answers: { nameEn: 'Green cup for help' },
    offers: { axes: [], offers: [] }, mediaIds: [], privateReview: {},
  });
  assert.match(await products('draft'), /Green cup for help/);
  const sent = await submitProductIntake(f.db,
    { ...f.ctx, requestId: 'help-me-list', expectedRevision: String(draft.revision) },
    { draftId: draft.id, versionId: draft.versionId, intent: 'help', note: 'Which category fits the cup?' });
  await saveControl(f.db, 'reviewer', { key: 'listingHelp', revision: null, currentStart: null, starts: null,
    rule: { mode: 'paused', shops: [], checks: [] }, reason: 'Keep earlier requests during this pause.' });
  assert.doesNotMatch(await products('draft'), /Green cup for help/);
  assert.match(await help(), /Green cup for help/);
  await triageProductIntake(f.db,
    { actorId: 'reviewer', requestId: 'staff-asks-for-detail', expectedRevision: String(sent.revision), now: Date.now() },
    { caseId: sent.caseId, versionId: sent.versionId, outcome: 'needs_information', sellerMessage: 'What do you make the cup from?' });
  assert.match(await help(), /Check the reply from Hastabazaar/);
  f.sqlite.exec("INSERT INTO categories(id,slug,name_en,is_active,sort_order,created_at,updated_at) VALUES('unmapped','fictional-new','Fictional baskets',1,0,1,1)");
  const next = await saveProductWorkspace(f.db, { ...f.ctx, requestId: 'save-unmapped-cup',
    expectedRevision: String(f.attached.revision), now: f.now + 3 }, { ...f.input, categoryId: 'unmapped' });
  await submitProductIntake(f.db, { ...f.ctx, requestId: 'review-unmapped-cup', expectedRevision: String(next.revision), now: f.now + 4 },
    { draftId: next.id, versionId: next.versionId, intent: 'review', note: '' });
  assert.match(await products('pending'), /Fictional new cup/);
  assert.doesNotMatch(await help(), /Fictional new cup/);
});
