import type {Route as BrowserRoute} from 'playwright-core';
import './helpers/seller-registration-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {mkdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {PDFDocument} from 'pdf-lib';
import {sellerRegistrationScopeFixture,registrationScopeOrigin as origin,type RegistrationScopeResponse} from './helpers/seller-registration-scope-fixture';
import {saveControl} from '../lib/control-centre/management';
import {readControl} from '../lib/control-centre/access';
import {initialRule} from '../lib/control-centre/features';
import {readSellerDraft} from '../lib/sellers/draft-store';
import {draftFieldNames} from '../lib/sellers/draft-contract';
import {getManagedMakerApplicationTerms} from '../lib/db/repositories/managed-maker-details';
import {getRegisteredSellerTerms} from '../lib/db/repositories/marketplace-settings';
import {MANAGED_SUPPLIER_AGREEMENT_VERSION} from '../lib/sellers/managed-identity';
import {stubFixtureLink} from './helpers/browser-fixture-link';
import {verifySellerDocument} from '../lib/sellers/document-review';

void test('actual retained registration details and fresh drafts cannot adopt another account identity evidence',{timeout:180000},async()=>{
 await checkRegistrationInBrowser('account');
});

void test('new seller submission requires both terms in the browser',{timeout:180000},async()=>{
 await checkRegistrationInBrowser('terms');
});

void test('seller document upload explains a rejected PDF and lets the seller replace it for review',{timeout:30000},async()=>{
 await checkRegistrationInBrowser('documents');
});

void test('wrong registration files can be cleared before autosave, after reload and after a later replacement',{timeout:60000},async()=>{
 await checkRegistrationInBrowser('remove');
});

void test('an applicant can undo, restore, then submit a removal without attaching a replacement',{timeout:60000},async()=>{
 await checkRegistrationInBrowser('withdraw');
});

for(const scenario of ['bankMaker','bankBusiness'] as const) void test(scenario+' can choose bank timing without saving bank data in registration',{timeout:60000},async()=>{
 await checkRegistrationInBrowser(scenario);
});

async function checkRegistrationInBrowser(check: 'bankMaker'|'bankBusiness'|'account' | 'terms' | 'documents' | 'remove' | 'withdraw') {
 const f=await sellerRegistrationScopeFixture();let release=()=>{};try{
  const {requireExistingCustomerApi}=await import('../lib/auth/customer');
  const forms=await import('../app/api/forms/[formId]/route'),drafts=await import('../app/api/seller-applications/draft/route');
  let rejectUpload=false, holdUpload=false, uploadAttempts=0;
  let mode:'details'|'new'='details',holdA=false,loseBUpdate=false,updates=0,held=()=>{};let gate=Promise.resolve();
  const managedTerms=await getManagedMakerApplicationTerms(f.db,Date.now(),MANAGED_SUPPLIER_AGREEMENT_VERSION);
  const {context:termsContext,percent}=await getRegisteredSellerTerms(f.db);
  const props=async()=>{const owner=await requireExistingCustomerApi();return{accountId:owner.userId,accountEmail:owner.email,mode,...(mode==='new'?{earlyBankDetails:(await readControl(f.db,'earlyBankDetails')).enabled,managedTerms,registeredTerms:{context:termsContext,percent}}:{})};};
  const code=(await build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`import React from'react';import{createRoot}from'react-dom/client';import{SellerRegistrationDetails,SellerRegistrationIntakeForm}from'./components/seller/seller-registration-intake-form';const root=createRoot(document.getElementById('root'));function render(p){root.render(<main><output data-testid='owner'>{p.accountId}</output>{p.mode==='new'?<SellerRegistrationIntakeForm {...p}/>:<SellerRegistrationDetails {...p}/>}</main>)}window.refreshOwner=async()=>render(await(await fetch('/fixture-props')).json());render(window.__BOOT__);`},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'framework-only',setup(b){stubFixtureLink(b);b.onResolve({filter:/^next\/navigation$/},()=>({path:'navigation',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:'export function useRouter(){return{refresh(){window.__refreshes=(window.__refreshes||0)+1},push(url){window.__next=url;window.__pushes=(window.__pushes||0)+1}}}'}));}}]})).outputFiles[0].text;
  const{chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright'),browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
   const context=await browser.newContext(),errors:string[]=[],failures:string[]=[];
   const shots=process.env.HB_TODAY_SCREENSHOTS;
   const css=check.startsWith('bank') || check==='remove' || check==='withdraw' ? (await postcss([tailwind()]).process((await readFile('app/globals.css','utf8')).replace("@import 'tailwindcss';","@import 'tailwindcss' source(none);\n@source '../components/seller/seller-registration-intake-form.tsx';\n@source '../components/ui/button.tsx';\n@source '../components/ui/input.tsx';\n@source '../components/ui/ask-before-change.ts';"),{from:resolve('app/globals.css')})).css:'';
   await context.route('**/*',async(route:BrowserRoute)=>{
    const incoming=route.request(),url=new URL(incoming.url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/fixture.js')return route.fulfill({status:200,contentType:'text/javascript',body:code});
    if(url.pathname==='/fixture-props')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(await props())});
    if(url.pathname==='/registration-fixture')return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style><style>[data-slot="checkbox"] { display: inline-flex; inline-size: 16px; block-size: 16px; }</style><link rel="icon" href="data:,"></head><body><div id="root"></div><script>window.__BOOT__='+JSON.stringify(await props()).replaceAll('<','\\u003c')+'</script><script src="/fixture.js"></script></body></html>'});
    const request=new Request(url,{method:incoming.method(),headers:{...incoming.headers(),origin},...(incoming.postDataBuffer()?{body:Uint8Array.from(incoming.postDataBuffer()??[]).buffer}: {})});let response:Response;
    if(url.pathname.startsWith('/api/forms/'))response=await forms.GET(request,{params:Promise.resolve({formId:decodeURIComponent(url.pathname.slice('/api/forms/'.length))})});
    else if(url.pathname==='/api/seller-registrations'){
     if(request.method==='GET'){const own=globalThis.registrationScopeIdentity?.userId;response=await f.api.GET(request);if(holdA&&own==='subject-registration-a'){holdA=false;held();await gate;}}
     else { response=await f.api[request.method==='PUT'?'PUT':'POST'](request); if(request.method==='PUT'&&response.ok){updates++;if(loseBUpdate){loseBUpdate=false;return route.abort('failed');}} }
    }else if(url.pathname==='/api/seller-applications/draft'){
     if(check==='remove' && request.method==='PUT' && (await request.clone().formData()).has('representativeIdentity')){
      uploadAttempts++;
      if(rejectUpload){rejectUpload=false;return route.fulfill({status:503,json:{error:'Test unavailable'}});}
     }
     response=await drafts[request.method==='PUT'?'PUT':request.method==='DELETE'?'DELETE':'GET'](request);
     if(holdUpload&&request.method==='PUT'){holdUpload=false;held();await gate;}
    }
    else return route.abort();
    return route.fulfill({status:response.status,contentType:response.headers.get('content-type')??'application/json',body:Buffer.from(await response.arrayBuffer())});
   });
   const page=await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',(error:Error)=>errors.push(error.message));
   const reference=()=>page.locator('input[name="governmentIdDescription"]');
   const openSavedIdentity = async () => {
    const group = page.locator('details').filter({has:reference()});
    await group.waitFor();
    if (!(await reference().isVisible())) await group.locator('summary').first().click();
    await reference().waitFor();
   };
   const setRemoval=async(mode:'paused'|'on')=>{
    const key='registrationWithdrawal';
    const {setting}=await readControl(f.db,key);
    await saveControl(f.db,'reviewer',{key,revision:setting.revision,currentStart:null,starts:null,
     reason:'Test removal on pending applications.',rule:{...initialRule(key),mode}});
   };
   if(check==='withdraw'){
    f.select('registration-b');
    const original=new Map(f.objects);
    await page.goto(origin+'/registration-fixture');
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    const picker=page.locator('input[name="representativeIdentity"]');
    const section=page.locator('#registration-documents');
    const showDocuments=async()=>{
     const details=page.locator('details').filter({has:picker});
     if(!await section.isVisible() && await details.count())await details.locator('summary').first().click();
    };
    const remove=page.getByRole('button',{name:/Remove submitted Government ID/});
    const confirm=page.getByRole('dialog').getByRole('button',{name:'Remove file',exact:true});
    await setRemoval('paused');
    await page.reload();
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    await showDocuments();
    for(const width of [390,1440]){
     await page.setViewportSize({width,height:900});
     await section.getByText(/Removal is paused/).waitFor();
     assert.equal(await remove.count(),0);
     assert.equal(await section.getByRole('button',{name:/Replace submitted Government ID/}).isEnabled(),true);
    }
    await setRemoval('on');
    await page.reload();
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    for(const width of [390,1440]){
     await page.setViewportSize({width,height:900});
     await showDocuments();
     assert.equal(await remove.count(),1,await section.innerText());
     await remove.click();await confirm.click();
     await page.getByText(/Submit your updated details to remove/).waitFor();
     assert.equal(await picker.isDisabled(),true);
     if(shots)await section.screenshot({path:resolve(shots,'withdraw-'+width+'.png')});
     await page.getByRole('button',{name:'Undo removal',exact:true}).click();
     assert.equal(await picker.isEnabled(),true);
    }
    await remove.click();await confirm.click();
    await page.getByText('Progress saved to your account.',{exact:true}).waitFor();
    assert.deepEqual((await readSellerDraft(f.db,'registration-b'))?.answers.withdrawDocument,['1:representativeIdentity']);
    await page.reload();await page.getByText(/Saved progress restored/).first().waitFor();
    await showDocuments();
    await page.getByRole('button',{name:'Undo removal'}).waitFor();
    await page.getByRole('button',{name:'Submit updated details for review',exact:true}).click();
    await page.getByRole('heading',{name:'Registration details saved',exact:true}).waitFor({timeout:6000})
     .catch(async()=>assert.fail(await page.getByRole('alert').allTextContents().then((a:string[])=>a.join(' '))));
    await page.reload();
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    await showDocuments();
    assert.ok(await picker.isVisible());
    assert.equal(await remove.count(),0);
    assert.equal(await picker.inputValue(),'');
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM seller_documents WHERE status='withdrawn'").get()!.n,1);
    assert.deepEqual(f.objects,original);
    assert.deepEqual(errors,[]);
    return;
   }
   if(check==='remove'){
    await setRemoval('paused'); // Draft uploads must always be removable.
    f.select('registration-c');
    mode='new';
    const pdf=await PDFDocument.create();
    pdf.addPage().drawText('FICTIONAL REGISTRATION PROOF');
    const originalFiles=new Map(f.objects);
    const sample={name:'wrong.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save({useObjectStreams:false}))};
    const identity=page.locator('input[name="representativeIdentity"]');
    const remove=page.getByRole('button',{name:/Remove file for Government ID/});
    const confirm=page.getByRole('dialog').getByRole('button',{name:'Remove file',exact:true});
    const saved=()=>readSellerDraft(f.db,'registration-c');
    const save=page.getByRole('button',{name:'Save progress now',exact:true});
    const waitSaved=()=>page.getByText('Progress saved to your account.',{exact:true}).waitFor();
    await page.goto(origin+'/registration-fixture');
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    await identity.setInputFiles({...sample,name:'incorrect.txt',mimeType:'text/plain'});
    await remove.click();
    await confirm.press('Enter');
    await waitSaved();
    await page.locator('input[name="representativeIdentity"]:focus').waitFor();
    assert.equal(await identity.inputValue(),'');
    assert.deepEqual((await saved())?.files,{});
    await identity.setInputFiles(sample);
    await save.click();await waitSaved();
    assert.equal((await saved())?.files.representativeIdentity.name,'wrong.pdf');
    await page.reload();
    await remove.waitFor();
    for(const width of [390,1440]){
     await page.setViewportSize({width,height:860});
     const section=page.locator('#registration-documents');
     assert.ok(await section.evaluate((el:Element)=>el.scrollWidth<=el.clientWidth+1));
     if(shots)await section.screenshot({path:resolve(shots,'remove-'+width+'.png')});
     await remove.click();
     if(shots)await page.getByRole('dialog').screenshot({path:resolve(shots,'confirm-'+width+'.png')});
     await page.getByRole('button',{name:'Go back',exact:true}).click();
     assert.equal((await saved())?.files.representativeIdentity.name,'wrong.pdf');
    }
    await remove.click();await confirm.click();await waitSaved();
    assert.deepEqual((await saved())?.files,{});
    assert.deepEqual(f.objects,originalFiles);
    await page.reload();
    await page.getByText(/Saved progress restored/).first().waitFor();
    assert.equal(await remove.count(),0);
    await identity.setInputFiles(sample);
    await save.click();await waitSaved();
    await remove.click();await confirm.click();await waitSaved();
    await identity.setInputFiles({...sample,name:'correct.pdf'});
    await save.click();await waitSaved();
    await reference().fill('FICTIONAL CORRECT ID');
    await save.click();await waitSaved();
    assert.equal((await saved())?.files.representativeIdentity.name,'correct.pdf');
    await page.reload();await remove.waitFor();
    await remove.click();await confirm.click();await waitSaved();
    assert.equal((await saved())?.answers.governmentIdDescription[0],'FICTIONAL CORRECT ID');
    assert.deepEqual(f.objects,originalFiles);

    // A retry must never upload a document the applicant just cleared.
    rejectUpload=true;
    const before=uploadAttempts;
    await identity.setInputFiles(sample);
    await save.click();
    await page.getByText(/Saving could not be confirmed/).first().waitFor();
    await remove.click();await confirm.click();await waitSaved();
    assert.equal(uploadAttempts,before+1);
    assert.deepEqual((await saved())?.files,{});

    // The server may save the first file while the seller is removing it.
    const reached=new Promise<void>(resolve=>{held=resolve;});
    gate=new Promise<void>(resolve=>{release=resolve;});
    holdUpload=true;
    await identity.setInputFiles(sample);
    await save.click();
    await reached;
    try{
     await remove.click();await confirm.click();
     assert.equal(await identity.inputValue(),'');
    }finally{release();}
    await waitSaved();
    assert.deepEqual((await saved())?.files,{});
    assert.deepEqual(f.objects,originalFiles);
    assert.deepEqual(errors,[]);
    return;
   }
   if(check==='documents'){
    f.select('registration-a');
    const sellerId = String(f.sqlite.prepare("SELECT id FROM seller_profiles WHERE user_id='registration-a'").get()!.id);
    f.sqlite.prepare("UPDATE seller_profiles SET status='under_review' WHERE id=?").run(sellerId);
    f.sqlite.prepare("UPDATE seller_participation_profiles SET application_stage='approved_for_activation' WHERE seller_id=?").run(sellerId);
    await page.goto(origin+'/registration-fixture');
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    const submit = page.getByRole('button',{name:'Submit updated details for review',exact:true});
    // This retained application has no contact number. Submission should open the right group.
    await submit.click();
    const phone = page.locator('input[name="phone"]:focus');
    await phone.waitFor();
    await phone.fill('9866666661');
    const identity = page.locator('input[name="representativeIdentity"]');
    await identity.setInputFiles({name:'broken-test.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7\nInvalid fixture')});
    await submit.click();
    await page.getByRole('alert').filter({hasText:'Government ID document (optional): Use a valid, unencrypted PDF'}).waitFor();
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM seller_documents WHERE seller_id=?').get(sellerId)?.n,0);

    const sample = async (name: string, text: string) => {
     const pdf = await PDFDocument.create();
     pdf.addPage([300,400]).drawText(text);
     return {name,mimeType:'application/pdf',buffer:Buffer.from(await pdf.save({useObjectStreams:false}))};
    };
    await identity.setInputFiles(await sample('test-identity.pdf','SAMPLE IDENTITY FOR TESTING'));
    await page.locator('input[name="personalPanCertificate"]').setInputFiles(await sample('test-pan.pdf','SAMPLE PAN FOR TESTING'));
    await submit.click();
    await page.getByRole('heading',{name:'Registration details saved',exact:true}).waitFor();

    const documents = f.sqlite.prepare('SELECT id,kind,status FROM seller_documents WHERE seller_id=? ORDER BY kind').all(sellerId);
    assert.deepEqual(documents.map(row=>[row.kind,row.status]),[['pan_certificate','pending'],['representative_identity','pending']]);
    for(const document of documents) {
     await verifySellerDocument(f.db,{sellerId,documentId:String(document.id),actorId:'reviewer',
      reason:'Review the exact fictional document for the local fixture.',now:Date.now()});
    }
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM seller_documents WHERE seller_id=? AND status='verified'").get(sellerId)?.n,2);
    assert.equal(f.sqlite.prepare('SELECT application_stage FROM seller_participation_profiles WHERE seller_id=?').get(sellerId)?.application_stage,'approved_for_activation');
    assert.equal(await readSellerDraft(f.db,'registration-a'),null);
    assert.deepEqual(errors,[]);
    return;
   }
   if(check==='bankMaker'||check==='bankBusiness'){
    f.select('registration-c');
    mode='new';
    const registered=check==='bankBusiness';
    const key='earlyBankDetails';
    const change=async(mode:'paused'|'on')=>{
     const {setting}=await readControl(f.db,key);
     await saveControl(f.db,'reviewer',{key,revision:setting.revision,currentStart:null,starts:null,reason:'Check the bank choice.',rule:{...initialRule(key),mode}});
    };
    await change('paused');
    await page.goto(origin+'/registration-fixture');
    await page.getByText(/After your shop is approved, go to Earnings/).waitFor();
    assert.equal(await page.locator('[name=nextAfterRegistration]').count(),0);
    await change('on');
    await page.reload();
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    if(registered) await page.getByLabel('How you want to sell').selectOption('yes');
    else {
      await page.locator('select[name=governmentIdType]').selectOption('national_id');
      await reference().fill('ID-TEST-123');
    }
    const later=page.getByRole('radio',{name:'I’ll add them later'});
    const now=page.getByRole('radio',{name:'Add bank details now'});
    assert.ok(await later.isChecked());
    for(const width of [375,1440]) {
      await page.setViewportSize({width,height:880});
      await now.check();
      await page.getByText(/We’ll save your application first/).waitFor();
      assert.equal(await now.evaluate((el:Element)=>el.closest('fieldset')!.scrollWidth<=el.closest('fieldset')!.clientWidth+1),true);
      await later.check();
    }
    if(!registered)await now.check();
    await page.locator('[name=phone]').fill('9866666663');
    await page.locator('select[name=province]').selectOption('Bagmati');
    await page.locator('select[name=district]').selectOption('Kathmandu');
    await page.locator('[name=municipality]').fill('Kathmandu');
    await page.locator('[name=pickupAddress]').fill('Sample Street, Kathmandu');
    if(await page.locator('[name=returnAddress]').isVisible())await page.locator('[name=returnAddress]').fill('Sample Street, Kathmandu');
    if(registered)await page.locator('input[name=acceptedTerms]').check();
    else await page.getByRole('checkbox',{name:/I have read and accept the selling terms with/}).click();
    await page.locator('[name=applicationAcknowledgement]').check();
    await page.getByRole('button',{name:'Submit application',exact:true}).click();
    await page.getByRole('heading',{name:'Application submitted',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>(window as unknown as {__next?:string}).__next),registered?undefined:'/seller/finance#bank-details');
    const row=f.sqlite.prepare("SELECT answers_json FROM seller_registration_intakes WHERE user_id='registration-c'").get();
    assert.ok(row);
    assert.doesNotMatch(String(row.answers_json),/nextAfterRegistration|bankAccountNumber|bankVerification/);
    assert.deepEqual(errors,[]);
    return;
   }
   if(check==='terms'){
    f.select('registration-c');
    mode='new';
    await page.goto(origin+'/registration-fixture');
    await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
    const submit=page.getByRole('button',{name:'Submit application',exact:true});
    const routeChoice=page.getByLabel('How you want to sell');
    const acknowledgment=page.locator('input[name="applicationAcknowledgement"]');
    const save=page.getByRole('button',{name:'Save progress now',exact:true});
    assert.equal(await submit.isDisabled(),true);
    assert.equal(await save.isEnabled(),true);
    await reference().fill('FICTIONAL-UNSUBMITTED-CITIZENSHIP');
    await save.click();
    await page.getByText('Progress saved to your account.',{exact:true}).waitFor();
    const savedDraft=await readSellerDraft(f.db,'registration-c');
    assert.equal(savedDraft?.answers.governmentIdDescription?.[0],'FICTIONAL-UNSUBMITTED-CITIZENSHIP');
    assert.equal(savedDraft?.answers.applicationAcknowledgement,undefined);
    assert.equal(await submit.isDisabled(),true);
    await page.getByRole('checkbox',{name:/I have read and accept the selling terms with/}).click();
    assert.equal(await submit.isDisabled(),true);
    await acknowledgment.check();
    assert.equal(await submit.isEnabled(),true);
    await routeChoice.selectOption('yes');
    assert.equal(await submit.isDisabled(),true);
    await acknowledgment.check();
    assert.equal(await submit.isDisabled(),true);
    assert.equal(await page.getByRole('link',{name:'Prohibited & Restricted Products Policy'}).getAttribute('href'),'/prohibited-products');
    const marketplaceAgreement=page.locator('input[name="acceptedTerms"]');
    await marketplaceAgreement.check();
    assert.equal(await submit.isEnabled(),true);
    await marketplaceAgreement.uncheck();
    assert.equal(await submit.isDisabled(),true);
    await routeChoice.selectOption('no');
    assert.equal(await acknowledgment.isChecked(),false);
    assert.equal(await submit.isDisabled(),true);
    assert.deepEqual(errors,[]);
    return;
   }
   f.select('registration-a');await page.goto(origin+'/registration-fixture');await openSavedIdentity();assert.equal(await reference().inputValue(),'PRIVATE-ORIGINAL-PASSPORT-A');
   f.select('registration-b');await page.evaluate(()=> (window as unknown as {refreshOwner:()=>void}).refreshOwner());await page.getByTestId('owner').getByText('registration-b',{exact:true}).waitFor();await openSavedIdentity();
   if(await reference().inputValue()!=='PRIVATE-ORIGINAL-NATIONAL-ID-B')failures.push('new B props adopted A private registration evidence');
   await page.getByRole('button',{name:'Save progress now',exact:true}).click();await page.getByText('Progress saved to your account.',{exact:true}).waitFor();
   const b=await readSellerDraft(f.db,'registration-b');if(b?.answers.governmentIdDescription?.[0]!=='PRIVATE-ORIGINAL-NATIONAL-ID-B')failures.push('a first B draft legitimately accepted leaked A defaults under B identity');
   assert.ok(b);const cleared=await drafts.DELETE(new Request(origin+'/api/seller-applications/draft',{method:'DELETE',headers:{origin,'X-Draft-Account':'registration-b','If-Match':b.revision}}));assert.equal(cleared.status,200,await cleared.text());
   // A real older owned draft uses passport while the current registration uses national ID.
   // Hidden route state must restore that exact type, and a lost successful native receipt
   // must replay the same update instead of creating another revision.
   const historical=new FormData();historical.set('payload',JSON.stringify({revision:null,changeId:crypto.randomUUID(),attemptId:'registration_v1_'+crypto.randomUUID(),formVersion:1,answers:{...b.answers,governmentIdType:['passport'],governmentIdDescription:['PRIVATE-LEGACY-DRAFT-PASSPORT-B']},files:{}}));
   const legacy=await drafts.PUT(new Request(origin+'/api/seller-applications/draft',{method:'PUT',headers:{origin,'X-Draft-Account':'registration-b'},body:historical}));assert.equal(legacy.status,200,await legacy.text());
   await page.reload();await page.getByText(/Saved progress restored/).waitFor();assert.equal(await page.locator('[name="governmentIdType"]').inputValue(),'passport');assert.equal(await reference().inputValue(),'PRIVATE-LEGACY-DRAFT-PASSPORT-B');await openSavedIdentity();await page.getByLabel(/Passport number/).waitFor();
   loseBUpdate=true;await page.getByRole('button',{name:'Submit updated details for review',exact:true}).click();await page.getByRole('alert').filter({hasText:/fetch|confirm|retry/i}).waitFor();
   const readB=async()=>{const response=await f.api.GET(new Request(origin+'/api/seller-registrations',{headers:{'X-Hastabazaar-Actor':'registration-b'}}));assert.equal(response.status,200);return(await response.json() as RegistrationScopeResponse).registration;};
   const committed=await readB();assert.equal(committed.version,2);assert.equal(committed.answers.governmentIdType[0],'passport');assert.equal(committed.answers.governmentIdDescription[0],'PRIVATE-LEGACY-DRAFT-PASSPORT-B');
   await page.getByRole('button',{name:'Submit updated details for review',exact:true}).click();await page.getByRole('heading',{name:'Registration details saved',exact:true}).waitFor();assert.equal(updates,2);assert.equal((await readB()).version,2,'exact successful receipt replay does not write a second revision');
   assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM user_roles WHERE user_id='registration-b' AND role='seller'").get()!.n,0,'saved optional details do not activate selling');
   // A permitted native A read can arrive late; it must never become B's current details.
   f.select('registration-a');const ready=new Promise<void>(resolve=>{held=resolve});gate=new Promise<void>(resolve=>{release=resolve});holdA=true;await page.goto(origin+'/registration-fixture');await ready;
   f.select('registration-b');await page.evaluate(()=> (window as unknown as {refreshOwner:()=>void}).refreshOwner());await page.getByTestId('owner').getByText('registration-b',{exact:true}).waitFor();release();await openSavedIdentity();await page.waitForTimeout(100);
   if(await reference().inputValue()==='PRIVATE-ORIGINAL-PASSPORT-A')failures.push('late native A read became B private form data');
   const draftAnswers=Object.fromEntries(Object.entries(committed.answers).filter(([key])=>draftFieldNames.has(key)));
   const unspecified=new FormData();unspecified.set('payload',JSON.stringify({revision:null,changeId:crypto.randomUUID(),attemptId:'registration_v2_'+crypto.randomUUID(),formVersion:1,answers:{...draftAnswers,governmentIdType:[''],governmentIdDescription:['PRIVATE-UNSPECIFIED-HISTORICAL-REFERENCE-B']},files:{}}));
   const unspecifiedSaved=await drafts.PUT(new Request(origin+'/api/seller-applications/draft',{method:'PUT',headers:{origin,'X-Draft-Account':'registration-b'},body:unspecified}));assert.equal(unspecifiedSaved.status,200,await unspecifiedSaved.clone().text());const unknownReceipt=await readSellerDraft(f.db,'registration-b');assert.ok(unknownReceipt);
   await page.reload();await page.getByText(/Saved progress restored/).waitFor();assert.equal(await page.locator('[name="governmentIdType"]').inputValue(),'');assert.equal(await reference().inputValue(),'PRIVATE-UNSPECIFIED-HISTORICAL-REFERENCE-B');await openSavedIdentity();await page.getByLabel(/Government ID number/).waitFor();
   await page.locator('select[name="governmentIdType"]').selectOption('citizenship');assert.equal(await reference().inputValue(),'');assert.equal(await page.locator('[name="governmentIdType"]').inputValue(),'citizenship');
   f.select('registration-c');mode='new';await page.evaluate(()=> (window as unknown as {refreshOwner:()=>void}).refreshOwner());await page.getByTestId('owner').getByText('registration-c',{exact:true}).waitFor();await reference().waitFor();
   await page.getByText('Progress saves automatically to your account.',{exact:true}).waitFor();
   const types=page.locator('select[name="governmentIdType"]');
   assert.equal(await types.inputValue(),'');
   await types.selectOption('driving_licence');
   assert.equal(await types.inputValue(),'driving_licence');
   // Even before new props arrive, the native first-write guard rejects the old account.
   await reference().fill('PRIVATE-UNSAVED-C');f.select('registration-b');await page.getByRole('button',{name:'Save progress now',exact:true}).click();await page.getByRole('alert').filter({hasText:/account access changed/i}).waitFor();assert.equal(await reference().count(),0);assert.equal(await readSellerDraft(f.db,'registration-c'),null);assert.equal((await readSellerDraft(f.db,'registration-b'))?.revision,unknownReceipt.revision,'denied C write cannot alter B retained draft');
   const accountShots=shots ?? '.test-artifacts/t31';
   await mkdir(accountShots,{recursive:true});
   await page.screenshot({path:resolve(accountShots,'seller-registration-current-scope.png'),fullPage:true});
   assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
  }finally{release();await browser.close();}
 }finally{globalThis.registrationScopeIdentity=null;f.dispose();}
}
