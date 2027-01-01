import './helpers/seller-registration-runtime';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sellerRegistrationScopeFixture, registrationScopeOrigin as origin, registrationAddressFixture } from './helpers/seller-registration-scope-fixture';
import { passivePdfFixture } from './helpers/passive-pdf';
import { getRegisteredSellerTerms } from '../lib/db/repositories/marketplace-settings';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { initialRule, parseRule, type Rule } from '../lib/control-centre/features';
import { getStudioReadiness } from '../lib/sellers/studio-readiness';
import { bankFormOptions, sellerBankState, reviewSellerBankDetails, submitSellerBankDetails } from '../lib/sellers/bank-details';
import { withdrawProtectedChange } from '../lib/sellers/protected-change-disposition';
import { requestSellerChecklistItem } from '../lib/sellers/shop-checklist-notices';
import { bankReminderAt, firstBankAccess, readBankReminder } from '../lib/sellers/bank-options';

async function registerBusiness(f:Awaited<ReturnType<typeof sellerRegistrationScopeFixture>>) {
  f.select('registration-c');
  const data=new FormData();
  const terms=await getRegisteredSellerTerms(f.db);
  for(const [key,value] of Object.entries({...registrationAddressFixture,email:globalThis.registrationScopeIdentity!.email,
    phone:'9866666663',requestId:crypto.randomUUID(),formVersion:'1',hasBusinessTaxRegistration:'yes',
    acceptedTerms:'yes',applicationAcknowledgement:'yes',sellerAgreementContext:terms.context}))data.set(key,value);
  const response=await f.api.POST(new Request(origin+'/api/seller-registrations',{method:'POST',headers:{origin},body:data}));
  assert.equal(response.status,201,await response.text());
}

type Key='earlyBankDetails'|'bankProofRemoval'|'bankReminders';
async function save(db:D1Database,key:Key,fields:Partial<Rule>,starts:number|null=null) {
  const {setting}=await readControl(db,key);
  await saveControl(db,'reviewer',{key,reason:'Check optional bank setup for a fictional shop.',
    revision:setting.revision,currentStart:setting.planned?.at??null,starts,rule:{...initialRule(key),...fields}});
}

void test('bank reminder thresholds only accept supported milestones',()=>{
  for(const bad of ['never','toString',null,3,['sale']])assert.throws(()=>parseRule('bankReminders',{...initialRule('bankReminders'),bankReminderTime:bad}));
  assert.throws(()=>parseRule('earlyBankDetails',{...initialRule('earlyBankDetails'),bankReminderTime:'sale'}));
  assert.equal(bankReminderAt('sale','registration'),null);
  assert.equal(bankReminderAt('sale','sale'),'sale');
  assert.equal(bankReminderAt('earnings','sale'),null);
  assert.equal(bankReminderAt('registration','earnings'),'earnings');
});

void test('a pause during a staff request cannot queue an unavailable bank step',async t=>{
  const f=await sellerRegistrationScopeFixture();
  t.after(()=>{globalThis.registrationScopeIdentity=null;f.dispose();});
  const {db,sqlite}=f;
  const sellerId=String(sqlite.prepare("SELECT id FROM seller_profiles WHERE user_id='registration-b'").get()!.id);
  sqlite.prepare("UPDATE users SET auth_subject='fictional-bank-reviewer' WHERE id='reviewer'").run();
  const request={sellerId,actorId:'reviewer',authSubject:'fictional-bank-reviewer',requestId:crypto.randomUUID(),
    itemId:'bank',remind:false,note:'Add your account in Earnings before your first payout.',now:Date.now()};
  const count=()=>sqlite.prepare('SELECT COUNT(*) n FROM notification_messages WHERE related_id=?').get(sellerId+':bank')!.n;
  f.setBeforeBatch(()=>save(db,'earlyBankDetails',{mode:'paused'}));
  await assert.rejects(requestSellerChecklistItem(db,request));
  assert.equal((await firstBankAccess(db,sellerId,Date.now())).enabled,false);
  await assert.rejects(requestSellerChecklistItem(db,request),/checklist|approved/);
  assert.equal(count(),0);
  await save(db,'earlyBankDetails',{mode:'on'});
  await requestSellerChecklistItem(db,request);
  await requestSellerChecklistItem(db,request);
  assert.equal(count(),2);
});

void test('a pause at the first save cancels the submission but does not block an approved shop',async t=>{
  const f=await sellerRegistrationScopeFixture();
  t.after(()=>{globalThis.registrationScopeIdentity=null;f.dispose();});
  const {db,sqlite}=f;
  const actorId='registration-b';
  f.select(actorId);
  const sellerId=String(sqlite.prepare('SELECT id FROM seller_profiles WHERE user_id=?').get(actorId)!.id);
  const {revision}=await sellerBankState(db,sellerId);
  const id=crypto.randomUUID();
  const submit=()=>submitSellerBankDetails(db,{actorId,sellerId,revision,now:Date.now(),commandId:crypto.randomUUID(),
    details:{bankName:'Example Bank',bankBranch:'Test branch',payoutBeneficiary:'Test maker',bankAccountNumber:'1234'},
    document:{id,kind:'bank_verification',objectKey:'private/seller-documents/'+sellerId+'/'+id,originalName:'proof.png',mimeType:'image/png',sizeBytes:42}});
  f.setBeforeBatch(()=>save(db,'earlyBankDetails',{mode:'paused'}));
  await assert.rejects(submit());
  assert.equal((await sellerBankState(db,sellerId)).revision,revision);
  assert.equal((await firstBankAccess(db,sellerId,Date.now())).enabled,false);
  assert.equal(sqlite.prepare('SELECT id FROM seller_documents WHERE id=?').get(id),undefined);
  sqlite.prepare("UPDATE seller_profiles SET status='under_review' WHERE id=?").run(sellerId);
  sqlite.prepare("UPDATE seller_participation_profiles SET application_stage='approved_for_activation' WHERE seller_id=?").run(sellerId);
  await submit();
  const pending=await sellerBankState(db,sellerId);
  assert.equal((await bankFormOptions(db,sellerId,actorId,pending)).pendingAccount?.lastFour,'34');
});

for(const actor of ['registration-b','registration-c'] as const)void test('Update 14 · registration, control changes and private bank file lifecycle for '+(actor==='registration-b'?'managed maker':'registered business'),async t=>{
  const f=await sellerRegistrationScopeFixture();
  t.after(()=>{globalThis.registrationScopeIdentity=null;f.dispose();});
  const {db,sqlite}=f;
  if(actor==='registration-c')await registerBusiness(f);
  f.select(actor);
  const seller=String(sqlite.prepare('SELECT id FROM seller_profiles WHERE user_id=?').get(actor)!.id);
  const route=sqlite.prepare('SELECT participation_route AS route FROM seller_participation_profiles WHERE seller_id=?').get(seller)!.route;
  assert.equal(route,actor==='registration-b'?'managed_maker':'registered_seller');
  const original=sqlite.prepare('SELECT * FROM seller_registration_intakes WHERE seller_id=?').get(seller);
  const api=await import('../app/api/seller/bank-details/route');
  const url=origin+'/api/seller/bank-details',headers={origin,'X-Hastabazaar-Actor':actor};
  const get=async()=>{
    const response=await api.GET(new Request(url,{headers}));
    const text=await response.text();
    assert.equal(response.status,200,text);
    assert.doesNotMatch(text,/9900886655|Fictional payee|bankAccountNumber|originalName/);
    return JSON.parse(text) as {revision:string;status:string;canAdd:boolean;canRemove:boolean;pendingAccount:{lastFour:string}|null};
  };
  const post=(data:FormData)=>api.POST(new Request(url,{method:'POST',headers,body:data}));
  const make=(revision:string,action='submit')=>{
    const data=new FormData();
    for(const [key,value] of Object.entries({action,revision,commandId:crypto.randomUUID(),accountId:actor}))data.set(key,value);
    if(action==='submit')for(const [key,value] of Object.entries({bankAccountNumber:'9900886655',payoutBeneficiary:'Fictional payee',bankName:'Example Bank',bankBranch:'Test branch'}))data.set(key,value);
    if(action!=='remove')data.set('bankVerification',new File([passivePdfFixture(action)],action+'.pdf',{type:'application/pdf'}));
    return data;
  };
  const ok=async(data:FormData)=>{const r=await post(data);assert.equal(r.status,200,await r.text());};
  const initial=await get();
  assert.equal(initial.status,'missing');
  assert.equal(initial.canAdd,true);
  const card=async()=> (await getStudioReadiness(db,seller)).bankReminder;
  const {getSellerCenterAccess}=await import('../lib/db/repositories/seller-center-access');
  const {sellerAccountMenu}=await import('../lib/sellers/account-menu');
  const subject=sqlite.prepare('SELECT auth_subject FROM users WHERE id=?').get(actor)!.auth_subject;
  const viewer=await getSellerCenterAccess(db,String(subject));
  assert.equal(viewer?.sellerId,seller);
  const menu=()=>sellerAccountMenu(db,viewer!);
  assert.equal((await menu())?.bankHint,'Add before payout');
  assert.equal(await card(),'registration');
  const first=make(initial.revision);
  const before=f.objects.size;
  await save(db,'earlyBankDetails',{mode:'paused'});
  assert.equal((await get()).canAdd,false);
  assert.equal(await card(),null);
  assert.equal((await menu())?.bank,false);
  assert.equal((await post(first)).status,409);
  assert.equal(f.objects.size,before);
  const starts=Date.now()+60000;
  await save(db,'earlyBankDetails',{mode:'on'},starts);
  assert.equal((await firstBankAccess(db,seller,starts-1)).enabled,false);
  assert.equal((await firstBankAccess(db,seller,starts)).enabled,true);
  await save(db,'earlyBankDetails',{mode:'off'});
  assert.equal((await firstBankAccess(db,seller,starts+1)).enabled,false);
  await save(db,'earlyBankDetails',{mode:'on'});
  await save(db,'bankReminders',{mode:'selected',shops:[seller],bankReminderTime:'sale'});
  assert.equal(await card(),null);
  assert.equal(await readBankReminder(db,'other',Date.now(),'earnings'),null);
  assert.equal(await readBankReminder(db,seller,Date.now(),'sale'),'sale');
  await save(db,'bankReminders',{mode:'paused'});
  assert.equal((await menu())?.bankHint,null);
  assert.equal(await readBankReminder(db,seller,Date.now(),'earnings'),null);
  await save(db,'bankReminders',{mode:'on'});
  await ok(first); // Exact retries of the first upload are covered by seller-bank-scope.
  const pending=await get();
  assert.equal(pending.status,'pending');assert.equal(pending.pendingAccount?.lastFour,'6655');
  assert.equal(pending.canRemove,true);assert.ok(!await card());
  await save(db,'earlyBankDetails',{mode:'paused'});
  assert.equal((await menu())?.bankHint,'Under review');
  const remove=make(pending.revision,'remove');
  await save(db,'bankProofRemoval',{mode:'paused'});
  assert.equal((await get()).canRemove,false);
  const change=(await sellerBankState(db,seller)).change!;
  await assert.rejects(withdrawProtectedChange(db,{actorId:actor,caseId:change.id,expectedVersion:change.version,reason:'Take back my first bank file.',now:Date.now(),requestId:crypto.randomUUID()}),/Earnings/);
  assert.equal((await post(remove)).status,409);
  const replace=make(pending.revision,'replaceFile');
  await ok(replace);await ok(replace);
  await save(db,'bankProofRemoval',{mode:'selected',shops:[seller]});
  assert.equal((await post(remove)).status,409);
  const next=await get();
  assert.equal(next.pendingAccount?.lastFour,'6655');
  assert.equal(next.canRemove,true);
  assert.notEqual(pending.revision,next.revision);
  const withdraw=make(next.revision,'remove');
  f.select('registration-a');
  assert.equal((await post(withdraw)).status,403);
  f.select(actor);
  f.setBeforeBatch(()=>save(db,'bankProofRemoval',{mode:'paused'}));
  assert.equal((await post(withdraw)).status,409);
  assert.equal((await get()).revision,next.revision);
  await save(db,'bankProofRemoval',{mode:'on'});
  await ok(withdraw);
  assert.equal(f.objects.size,before+2);
  const missing=await get();
  assert.equal(missing.status,'missing');assert.equal(missing.pendingAccount,null);
  assert.equal(missing.canAdd,true);
  assert.equal(await card(),'registration');
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM seller_documents WHERE seller_id=? AND kind='bank_verification' AND status='withdrawn'").get(seller)!.n,2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM seller_capability_holds WHERE seller_id=? AND capability='payouts' AND released_at IS NULL").get(seller)!.n,1);
  assert.equal((await getStudioReadiness(db,seller)).payouts,false);
  await assert.rejects(reviewSellerBankDetails(db,{actorId:'reviewer',sellerId:seller,revision:next.revision,reason:'Fictional owner reviewed.',reference:'TEST-OLD',ownershipBasis:'same_person',releaseBankHold:true,identityEvidenceConfirmed:true,now:Date.now()}));
  await ok(make(missing.revision));
  await ok(withdraw);
  assert.equal((await sellerBankState(db,seller)).status,'pending');
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM seller_protected_change_cases WHERE seller_id=? AND kind='bank'").get(seller)!.n,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM seller_beneficiary_versions WHERE seller_id=?').get(seller)!.n,0);
  assert.deepEqual(sqlite.prepare('SELECT * FROM seller_registration_intakes WHERE seller_id=?').get(seller),original);
});
