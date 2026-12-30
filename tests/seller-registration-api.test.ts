import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { getManagedMakerApplicationTerms } from '../lib/db/repositories/managed-maker-details';
import { getRegisteredSellerTerms } from '../lib/db/repositories/marketplace-settings';
import { startSellerRegistration } from '../lib/db/repositories/seller-commercial-access';
import { MANAGED_SUPPLIER_AGREEMENT_VERSION } from '../lib/sellers/managed-identity';
import { companyStoreMakerFixture } from './helpers/company-store-maker-fixture';
import { applyOptionalMakerId } from './helpers/optional-maker-id-fixture';
import { getAcceptedManagedTerms } from '../lib/managed-commerce/accepted-terms';
import { addGovernmentId } from './helpers/managed-identity-fixture';
import { passivePdfFixture } from './helpers/passive-pdf';
import { verifySellerDocument } from '../lib/sellers/document-review';

declare global {
  var registrationTestDb: D1Database;
  var registrationTestUploads: string[];
  var registrationTestActor: { userId: string; authSubject: string; email: string };
}
registerHooks({resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export const env={HASTABAZAAR_RUNTIME_ENV:"test",get DB(){return globalThis.registrationTestDb},MEDIA:{async put(key){globalThis.registrationTestUploads.push(key)}}}',shortCircuit:true};
  if (specifier === '@/lib/auth/customer') return {url:'data:text/javascript,export class CustomerAuthorizationError extends Error{}; export async function requireExistingCustomerApi(){return globalThis.registrationTestActor}',shortCircuit:true};
  if (specifier === '@/lib/auth/seller-center') return {url:'data:text/javascript,export class SellerCenterAuthorizationError extends Error{}; export async function requireSellerCenterApi(){return globalThis.registrationTestActor}',shortCircuit:true};
  return next(specifier,context);
}});

async function acceptManagedTerms(db: D1Database, data: FormData) {
  const terms = await getManagedMakerApplicationTerms(db, Date.now(), MANAGED_SUPPLIER_AGREEMENT_VERSION);
  data.set('managedAgreementAccepted', 'yes');
  data.set('managedAgreementContext', terms.context);
  data.set('managedAgreementVersion', terms.version);
  data.set('applicationAcknowledgement', 'yes');
}

function completeAddress(data:FormData) {
  for(const [key,value] of Object.entries({province:'Bagmati',district:'Kathmandu',municipality:'Kathmandu',
    pickupAddress:'Sample Lane, Ward 2',returnAddress:'Sample Lane, Ward 2'}))data.set(key,value);
}

for (const attach of [false, true]) void test('managed maker registers with an ID number ' + (attach ? 'and a file' : 'without any file') + ' and adds PAN later', async () => {
  const f = await companyStoreMakerFixture();
  try {
    applyOptionalMakerId(f.sqlite);
    globalThis.registrationTestUploads = [];
    globalThis.registrationTestDb = f.db;
    globalThis.registrationTestActor = { userId: 'maker-intake', authSubject: 'maker-intake', email: 'maker-intake@local.hastabazaar.test' };
    f.sqlite.exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at) VALUES('maker-intake','maker-intake','maker-intake@local.hastabazaar.test','Fictional maker','active',1,1);
      INSERT INTO user_roles(user_id,role,assigned_at) VALUES('maker-intake','customer',1);
      INSERT INTO account_email_verifications(user_id,email,verified_at) VALUES('maker-intake','maker-intake@local.hastabazaar.test',1);`);
    await startSellerRegistration(f.db, { userId: 'maker-intake', requestId: 'start-maker-intake', now: Date.now() });
    const api = await import('../app/api/seller-registrations/route');
    const data = new FormData();
    for (const [key, value] of Object.entries({
      requestId: 'maker-id-only', formVersion: '1', email: globalThis.registrationTestActor.email, hasBusinessTaxRegistration: 'no',
      legalName: 'Fictional Maker', tradingName: 'Fictional Shop', phone: '9800000002', locality: 'Example Street',
    })) data.set(key, value);
    completeAddress(data);
    await acceptManagedTerms(f.db, data);
    const submit = (method: 'POST' | 'PUT') => api[method](new Request('http://localhost:3018/api/seller-registrations', {
      method, headers: { origin: 'http://localhost:3018' }, body: data,
    }));
    for (const field of ['governmentIdType', 'governmentIdDescription']) {
      addGovernmentId(data);
      data.delete(field);
      const blocked = await submit('POST');
      assert.equal(blocked.status, 400);
      assert.equal((await blocked.json() as { field: string }).field, field);
    }
    addGovernmentId(data);
    data.set('governmentIdDescription', '    ');
    assert.equal((await submit('POST')).status, 400);
    addGovernmentId(data);
    data.set('personalPan', 'bad-pan');
    assert.equal((await submit('POST')).status, 400);
    data.delete('personalPan');
    data.set('personalPanCertificate', new File(['not a PDF'], 'bad.pdf', {type:'application/pdf'}));
    assert.equal((await submit('POST')).status, 400);
    data.delete('personalPanCertificate');
    data.set('governmentIdType', 'not-a-type');
    assert.equal((await submit('POST')).status, 400);
    data.set('governmentIdType', attach ? 'citizenship' : 'voter_id');
    if (!attach) data.delete('representativeIdentity');
    assert.equal(globalThis.registrationTestUploads.length, 0);
    const created = await submit('POST');
    assert.equal(created.status, 201, await created.clone().text());
    assert.deepEqual((await created.json() as {missing:string[]}).missing, []);
    assert.equal(globalThis.registrationTestUploads.length, Number(attach));
    const original = f.sqlite.prepare(`SELECT details.personal_pan,details.identity_document_id,details.seller_id,
      details.government_id_type,details.government_id_description,seller.support_phone,details.id,
      details.agreement_accepted_at,details.agreement_snapshot_json
      FROM managed_maker_application_details details JOIN seller_profiles seller ON seller.id=details.seller_id
      WHERE seller.user_id='maker-intake'`).get()!;
    assert.equal(original.personal_pan, null);
    assert.ok(original.agreement_accepted_at);
    assert.ok(original.agreement_snapshot_json);
    assert.equal(original.support_phone,'+9779800000002');
    assert.equal(original.government_id_type,attach ? 'citizenship' : 'voter_id');
    assert.equal(original.government_id_description,'SAMPLE-ID-001');
    assert.equal((await getAcceptedManagedTerms(f.db,String(original.seller_id),Date.now()))?.detailId, original.id);
    if (!attach) {
      assert.equal(original.identity_document_id,null);
      assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM seller_documents WHERE seller_id=?').get(original.seller_id)?.n,0);
    } else await verifySellerDocument(f.db,{sellerId:String(original.seller_id),documentId:String(original.identity_document_id),
      actorId:'reviewer',reason:'Check this isolated identity before the optional PAN arrives.',now:Date.now()});
    data.delete('representativeIdentity');
    const saved = await (await api.GET()).json() as {registration:{version:number}};
    data.set('revision', String(saved.registration.version));
    data.set('requestId', 'maker-add-pan');
    data.set('personalPan', '123456789');
    data.set('personalPanCertificate', new File([passivePdfFixture('Sample personal PAN')], 'sample-pan.pdf', {type:'application/pdf'}));
    data.delete('governmentIdDescription');
    const missing = await submit('PUT');
    assert.equal(missing.status, 400, await missing.text());
    data.set('governmentIdDescription', 'SAMPLE-ID-001');
    const updated = await submit('PUT');
    assert.equal(updated.status, 200, await updated.clone().text());
    assert.deepEqual((await updated.json() as {missing:string[]}).missing, []);
    assert.equal(globalThis.registrationTestUploads.length, 1 + Number(attach));
    const later = f.sqlite.prepare(`SELECT personal_pan,identity_document_id,agreement_accepted_at,agreement_snapshot_json
      FROM managed_maker_application_details WHERE seller_id=? AND personal_pan IS NOT NULL`).get(original.seller_id)!;
    assert.equal(later.personal_pan,'123456789');
    assert.equal(later.identity_document_id,original.identity_document_id);
    assert.equal(later.agreement_accepted_at, original.agreement_accepted_at);
    assert.equal(later.agreement_snapshot_json, original.agreement_snapshot_json);
    if (attach) assert.equal(f.sqlite.prepare('SELECT status FROM seller_documents WHERE id=?').get(original.identity_document_id)?.status, 'verified');
    else {
      data.delete('personalPanCertificate');
      data.set('requestId','maker-add-optional-id');
      data.set('revision',String(saved.registration.version + 1));
      data.set('representativeIdentity',new File([passivePdfFixture('Optional ID')],'later.pdf',{type:'application/pdf'}));
      const after = await submit('PUT');
      assert.equal(after.status,200,await after.clone().text());
      assert.equal(f.sqlite.prepare("SELECT status FROM seller_documents WHERE seller_id=? AND kind='representative_identity'").get(original.seller_id)?.status,'pending');
      assert.equal((await getAcceptedManagedTerms(f.db,String(original.seller_id),Date.now()))?.acceptedAt, original.agreement_accepted_at);
    }
    assert.equal(f.sqlite.prepare("SELECT status FROM seller_documents WHERE seller_id=? AND kind='pan_certificate'").get(original.seller_id)?.status, 'pending');
  } finally { f.dispose(); }
});

void test('optional registration without editorial publication preserves core identity guards and receipts', async () => {
  const f = await companyStoreMakerFixture();
  try {
    globalThis.registrationTestDb = f.db;
    globalThis.registrationTestUploads = [];
    globalThis.registrationTestActor = { userId: 'core-applicant', authSubject: 'core-applicant', email: 'core-applicant@local.hastabazaar.test' };
    f.sqlite.exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at) VALUES('core-applicant','core-applicant','core-applicant@local.hastabazaar.test','Fictional core applicant','active',1,1);
      INSERT INTO user_roles(user_id,role,assigned_at) VALUES('core-applicant','customer',1);`);
    const api = await import('../app/api/seller-registrations/route');
    const data = new FormData();
    data.set('requestId', 'core-registration'); data.set('formVersion', '1');
    data.set('phone', '9812345678');
    data.set('email', globalThis.registrationTestActor.email); data.set('hasBusinessTaxRegistration', 'no');
    const request = () => new Request('http://localhost:3018/api/seller-registrations', { method: 'POST', headers: { origin: 'http://localhost:3018' }, body: data });
    assert.equal((await api.POST(request())).status, 409, 'verified account email remains required');
    f.sqlite.exec("INSERT INTO account_email_verifications(user_id,email,verified_at) VALUES('core-applicant','core-applicant@local.hastabazaar.test',1)");
    await acceptManagedTerms(f.db, data);
    completeAddress(data);
    addGovernmentId(data);
    const created = await api.POST(request());
    assert.equal(created.status, 201, await created.text());
    assert.equal((await api.POST(request())).status, 200, 'lost-response retry reuses the same application');
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM seller_profiles WHERE user_id='core-applicant'").get()?.n, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM form_config_versions WHERE form_id='seller.application'").get()?.n, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE actor_id='core-applicant' AND action='form.core_answers'").get()?.n, 1);
  } finally { f.dispose(); }
});

void test('registration requires a contact phone, keeps email verification separate and supports owned dashboard edits',async()=>{
  const f=await companyStoreMakerFixture();
  try {
    globalThis.registrationTestDb=f.db; globalThis.registrationTestActor={userId:'api-user',authSubject:'api-user',email:'api@local.hastabazaar.test'};
    globalThis.registrationTestUploads = [];
    f.sqlite.exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at) VALUES ('api-user','api-user','api@local.hastabazaar.test','Fictional API applicant','active',1,1);
      INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('api-user','customer',1);
      INSERT INTO form_config_versions(id,form_id,version,revision,status,config_json,reason,created_by,created_at,updated_by,updated_at,published_by,published_at,last_request_id)
      VALUES ('api-v1','seller.application',1,1,'published','{"formId":"seller.application","fields":[{"id":"extra_note","key":"extra_note","label":"Additional note","type":"short_text","required":true,"order":0,"status":"active"}]}','Fixture','reviewer',1,'reviewer',1,'reviewer',1,'publish-api');`);
    const api=await import('../app/api/seller-registrations/route');
    const data=new FormData();data.set('requestId','api-first');data.set('formVersion','1');data.set('email',globalThis.registrationTestActor.email);data.set('phone','');data.set('hasBusinessTaxRegistration','no');
    const request=(method='POST',origin='http://localhost:3018')=>new Request('http://localhost:3018/api/seller-registrations',{method:method === 'PUT' ? 'PUT' : 'POST',headers:{origin},body:data});
    const unverified=await api.POST(request());assert.equal(unverified.status,409);assert.equal((await unverified.json() as {code:string}).code,'email_verification_required');
    f.sqlite.exec("INSERT INTO account_email_verifications(user_id,email,verified_at) VALUES ('api-user','api@local.hastabazaar.test',1)");
    assert.equal((await api.POST(request('POST','https://foreign.test'))).status,403);
    await acceptManagedTerms(f.db, data);
    completeAddress(data);
    addGovernmentId(data);
    const emptyPhone=await api.POST(request());
    assert.equal(emptyPhone.status,400);
    assert.equal((await emptyPhone.json() as {field:string}).field,'phone');
    assert.deepEqual(globalThis.registrationTestUploads,[]);
    data.set('phone','9812345678');
    const created=await api.POST(request());const first=await created.json() as {applicationReference:string;missing:string[];error?:string};assert.equal(created.status,201,first.error);assert.ok(first.missing.length);
    const retry=await api.POST(request());assert.equal(retry.status,200);assert.equal((await retry.json() as {applicationReference:string}).applicationReference,first.applicationReference);
    data.delete('representativeIdentity');
    data.delete('applicationAcknowledgement');
    const saved=await (await api.GET()).json() as {registration:{version:number}};
    data.set('requestId','api-update');data.set('revision',String(saved.registration.version));data.set('phone','123');
    assert.equal((await api.PUT(request('PUT'))).status,400);
    data.set('phone','');
    assert.equal((await api.PUT(request('PUT'))).status,400);
    assert.equal(f.sqlite.prepare("SELECT support_phone FROM seller_profiles WHERE user_id='api-user'").get()?.support_phone,'+9779812345678');
    data.set('phone','1234567890');data.set('phoneCountry','NP');
    const updated=await api.PUT(request('PUT'));assert.equal(updated.status,200,await updated.text());
    assert.equal(f.sqlite.prepare("SELECT support_phone FROM seller_profiles WHERE user_id='api-user'").get()?.support_phone,'+9771234567890');
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM account_phone_verifications WHERE user_id='api-user'").get()?.n,0);
    const sellerId = f.sqlite.prepare("SELECT id FROM seller_profiles WHERE user_id='api-user'").get()!.id;
    f.sqlite.prepare("INSERT INTO seller_documents(id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at) VALUES('verified-intake-id',?,'representative_identity','private/fixture-id','fictional.png','image/png',20,'verified',1)").run(sellerId);
    data.set('requestId','api-unrelated-phone'); data.set('revision','2'); data.set('phone','9800000001');
    const contact = await api.PUT(request('PUT')); assert.equal(contact.status,200,await contact.text());
    data.set('requestId','api-protected-name'); data.set('revision','3'); data.set('legalName','Different legal identity');
    assert.equal((await api.PUT(request('PUT'))).status,409, 'Verified identity facts require their own reviewed request.');
    assert.notEqual(f.sqlite.prepare('SELECT legal_name FROM seller_profiles WHERE id=?').get(sellerId)?.legal_name,'Different legal identity');
    globalThis.registrationTestActor={userId:'foreign-user',authSubject:'foreign-user',email:'foreign@local.hastabazaar.test'};
    assert.equal((await (await api.GET()).json() as {registration:unknown}).registration,null);
  } finally {f.sqlite.close();}
});

for (const route of ['registered', 'managed'] as const) {
  void test(`new ${route} submission requires two explicit acknowledgements and current terms`, async () => {
    const f = await companyStoreMakerFixture();
    try {
      globalThis.registrationTestDb = f.db;
      globalThis.registrationTestUploads = [];
      globalThis.registrationTestActor = { userId: 'applicant', authSubject: 'applicant', email: 'applicant@local.hastabazaar.test' };
      f.sqlite.exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at) VALUES('applicant','applicant','applicant@local.hastabazaar.test','Fictional applicant','active',1,1);
        INSERT INTO user_roles(user_id,role,assigned_at) VALUES('applicant','customer',1);
        INSERT INTO account_email_verifications(user_id,email,verified_at) VALUES('applicant','applicant@local.hastabazaar.test',1);`);
      await startSellerRegistration(f.db, { userId: 'applicant', requestId: 'start-new-consent', now: Date.now() });
      const api = await import('../app/api/seller-registrations/route');
      const data = new FormData();
      const registered = route === 'registered';
      data.set('email', globalThis.registrationTestActor.email);
      data.set('requestId', 'new-registration-consent');
      data.set('formVersion', '1');
      data.set('hasBusinessTaxRegistration', registered ? 'yes' : 'no');
      const submit = () => api.POST(new Request('http://localhost:3018/api/seller-registrations', {
        method: 'POST', headers: { origin: 'http://localhost:3018' }, body: data,
      }));
      const acceptance = registered ? 'acceptedTerms' : 'managedAgreementAccepted';
      const context = registered ? 'sellerAgreementContext' : 'managedAgreementContext';
      const terms = registered ? await getRegisteredSellerTerms(f.db)
        : await getManagedMakerApplicationTerms(f.db, Date.now(), MANAGED_SUPPLIER_AGREEMENT_VERSION);
      data.set(context, terms.context);
      if (!registered) data.set('managedAgreementVersion', MANAGED_SUPPLIER_AGREEMENT_VERSION);
      assert.equal((await submit()).status, 400, 'neither checkbox');
      data.set(acceptance, 'yes');
      assert.equal((await submit()).status, 400, 'agreement only');
      data.delete(acceptance);
      data.set('applicationAcknowledgement', 'yes');
      assert.equal((await submit()).status, 400, 'acknowledgement only');
      data.set(acceptance, 'yes');
      data.delete(context);
      assert.equal((await submit()).status, 409, 'agreement context missing');
      data.set(context, 'superseded-context');
      assert.equal((await submit()).status, 409, 'agreement context mismatches');
      data.set(context, terms.context);
      if (!registered) {
        data.set('managedAgreementVersion', 'superseded-version');
        assert.equal((await submit()).status, 409, 'agreement version mismatches');
        data.set('managedAgreementVersion', MANAGED_SUPPLIER_AGREEMENT_VERSION);
      }
      assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM seller_profiles WHERE user_id='applicant'").get()?.n, 0);
      completeAddress(data);
      for(const field of ['province','district','municipality','pickupAddress','returnAddress']){
        data.delete(field);
        const blocked=await submit();
        assert.equal(blocked.status,400,field);
        assert.equal((await blocked.json() as {field:string}).field,field);
        completeAddress(data);
      }
      assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM seller_profiles WHERE user_id='applicant'").get()?.n,0);
      if (!registered) addGovernmentId(data);
      const missingPhone = await submit();
      assert.equal(missingPhone.status, 400);
      assert.equal((await missingPhone.json() as { field: string }).field, 'phone');
      data.set('phone', '1234');
      assert.equal((await submit()).status, 400);
      data.set('phone', '9812345678');
      const created = await submit();
      assert.equal(created.status, 201, await created.text());
      assert.equal(f.sqlite.prepare("SELECT support_phone FROM seller_profiles WHERE user_id='applicant'").get()?.support_phone, '+9779812345678');
    } finally { f.dispose(); }
  });
}
