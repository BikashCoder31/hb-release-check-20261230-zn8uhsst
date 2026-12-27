import './helpers/seller-registration-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { passivePdfFixture } from './helpers/passive-pdf';
import { getManagedMakerApplicationTerms } from '../lib/db/repositories/managed-maker-details';
import { MANAGED_SUPPLIER_AGREEMENT_VERSION } from '../lib/sellers/managed-identity';
import { registrationAddressFixture, sellerRegistrationScopeFixture, registrationScopeOrigin as origin } from './helpers/seller-registration-scope-fixture';
import { readRegistration, readRegistrationProgress, saveRegistration } from '../lib/sellers/registration-store';
import { readOptionalRegistration } from '../lib/sellers/registration-intake';
import { validateSellerFormSubmission } from '../lib/forms/submission';
import { verifySellerDocument } from '../lib/sellers/document-review';
import { getSellerCenterAccess } from '../lib/db/repositories/seller-center-access';
import { reviewSellerApplication } from '../lib/db/repositories/seller-applications';
import { getSellerReadiness } from '../lib/sellers/readiness';
import { getSellerChecklist } from '../lib/sellers/shop-checklist';

Object.assign(globalThis, { registrationElement: createElement });
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/link') return {
    url: 'data:text/javascript,' + encodeURIComponent(
      "export default function Link({children,prefetch,scroll,...props}){return globalThis.registrationElement('a',props,children)}"),
    shortCircuit: true,
  };
  return next(specifier, context);
} });

void test('approved maker keeps current registration consent, corrects a missing phone and needs no personal PAN', async () => {
  const f = await sellerRegistrationScopeFixture();
  try {
    const { SellerRegistrationApplicationOverview } = await import('../components/seller/registration-application-overview');
    const { db, sqlite } = f;
    const ownerId = 'registration-c';
    f.select(ownerId);
    const terms = await getManagedMakerApplicationTerms(db, Date.now(), MANAGED_SUPPLIER_AGREEMENT_VERSION);
    const initial = new FormData(), requestId = crypto.randomUUID();
    for (const [key, value] of Object.entries({
      email:globalThis.registrationScopeIdentity!.email, requestId, formVersion:'1',
      hasBusinessTaxRegistration:'no', legalName:'Fictional Maker', tradingName:'Fictional Maker',
      locality:'Sample Lane', ...registrationAddressFixture, governmentIdType:'citizenship', governmentIdDescription:'SAMPLE-ID-123',
      managedAgreementAccepted:'yes', managedAgreementContext:terms.context, managedAgreementVersion:terms.version,
      applicationAcknowledgement:'yes',
    })) initial.set(key,value);
    // This retained application predates the required phone on new submissions.
    const legacySellerId = crypto.randomUUID();
    const email = globalThis.registrationScopeIdentity!.email;
    const identity = { id:crypto.randomUUID(), kind:'representative_identity' as const,
      objectKey:'private/seller-documents/'+legacySellerId+'/sample-id.pdf', originalName:'sample-id.pdf',
      mimeType:'application/pdf', sizeBytes:Buffer.byteLength(passivePdfFixture('Sample ID')) };
    const form = await validateSellerFormSubmission(db, 'seller.application', 1, [], undefined, {}, {optionalRegistration:true});
    await saveRegistration(db, { userId:ownerId, sellerId:legacySellerId, email, verificationEmail:email, previous:null,
      answers:readOptionalRegistration(initial), documents:{representativeIdentity:identity}, newDocuments:[identity],
      form, requestId, digest:'retained-phone-less-maker', now:Date.now() });
    const submitted = (await readRegistration(db, ownerId))!;
    const { sellerId, answers, documents } = submitted;
    const identityId = documents.representativeIdentity.id;
    const review = { sellerId, actorId:'reviewer', reason:'Review this fictional shop before opening.', expectedRegistrationVersion: submitted.version };
    await reviewSellerApplication(db, {...review, action:'start_review', requestId:'maker-start-review', now:Date.now()});
    await verifySellerDocument(db, {...review, documentId:identityId, now:Date.now()});
    const record = (await readRegistration(db, ownerId))!;
    await reviewSellerApplication(db, {...review, expectedRegistrationVersion:record.version, action:'approve_for_activation', requestId:'maker-approve', now:Date.now()});
    const viewer = (await getSellerCenterAccess(db, 'subject-registration-c'))!;
    const render = async () => renderToStaticMarkup(await SellerRegistrationApplicationOverview({db, viewer}));
    const before = await render();
    assert.match(before, /Agreement accepted/);
    assert.doesNotMatch(before, /Review agreement|Add document<|PAN certificate/);
    assert.match(before, /href="\/seller\/registration#registration-phone"[^>]*>Add contact phone/);
    assert.match(before, /href="\/seller\/registration#seller-registration-details"[^>]*>Edit my details/);
    const progress = await readRegistrationProgress(db, record, viewer.email, Date.now());
    assert.equal(progress.missing.length, 1, JSON.stringify(progress.missing));
    assert.match(progress.missing[0], /phone/);
    const readiness = await getSellerReadiness(db, sellerId);
    assert.equal(readiness.newOrders, false);
    assert.equal(readiness.checks.find(check => check.id === 'terms')?.sourceId, 'registration_details');
    for (const context of [{audience:'seller'}, {audience:'staff',actorId:'reviewer'}] as const) {
      const checklist = await getSellerChecklist(db, sellerId, {...context, ownerId, now:Date.now(), readiness});
      const items = checklist.groups.flatMap(group => group.items);
      assert.equal(items.find(item => item.id === 'agreement')?.status, 'ok');
      assert.equal(items.some(item => item.id === 'pan_certificate'), false);
      assert.equal(checklist.canSell, false);
    }
    const data = new FormData();
    for (const [key, values] of Object.entries(answers)) {
      if (key !== 'registrationEmail') for (const value of values) data.append(key, value);
    }
    data.set('phone', '');
    data.set('tradingName', 'Fictional Maker');
    data.set('email', viewer.email);
    data.set('revision', String(record.version));
    data.set('formVersion', '1');
    data.set('requestId', crypto.randomUUID());
    const missingPhone = await f.api.PUT(new Request(origin+'/api/seller-registrations', {
      method: 'PUT', headers:{origin,'X-Hastabazaar-Actor':ownerId}, body:data,
    }));
    assert.equal(missingPhone.status, 400);
    assert.equal((await missingPhone.json() as {field:string}).field, 'phone');
    assert.equal((await readRegistration(db, ownerId))?.version, record.version);
    data.set('phone', '9812345678');
    const update = await f.api.PUT(new Request(origin+'/api/seller-registrations', {
      method: 'PUT', headers:{origin,'X-Hastabazaar-Actor':ownerId}, body:data,
    }));
    assert.equal(update.status, 200, await update.clone().text());
    assert.deepEqual((await update.json() as {missing:string[]}).missing, []);
    const saved = (await readRegistration(db, ownerId))!;
    assert.ok(saved.ready);
    assert.equal(saved.documents.representativeIdentity.id, identityId);
    assert.equal(sqlite.prepare('SELECT status FROM seller_documents WHERE id=?').get(identityId)?.status, 'verified');
    const after = await render();
    assert.match(after, /Agreement accepted/);
    assert.doesNotMatch(after, /Review agreement|Add contact phone|Add document</);
    assert.equal((await getSellerReadiness(db, sellerId)).newOrders, false);
  } finally {
    globalThis.registrationScopeIdentity = null;
    f.dispose();
  }
});
