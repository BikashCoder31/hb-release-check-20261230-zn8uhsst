import assert from 'node:assert/strict';
import test from 'node:test';
import { saveConversionFees } from '../lib/managed-commerce/upgrade-fees';
import {
  conversionBank,
  conversionFixture,
} from './helpers/conversion-fixture';
import { passivePdfFixture } from './helpers/passive-pdf';
import {
  applyDueConversions,
  changeConversion,
  conversionPanel,
  reviewConversionFile,
  sendConversionEvidence,
} from '../lib/managed-commerce/conversion';
import { conversionQueue } from '../lib/managed-commerce/conversion-queue';
import { payoutRegistrationBlocker } from '../lib/payments/payout-registration-readiness';
import { resolveRuntimeEnvironment } from '../lib/staging/environment';

type Fixture = Awaited<ReturnType<typeof conversionFixture>>;
const reviewer = 'super_admin';
const confirm = async () => {};
const verify = { note: 'Checked ownership and private files.', verified: true };
function file(name: string) {
  return new File([passivePdfFixture('Fictional ' + name)], name + '.pdf', {
    type: 'application/pdf',
  });
}
async function form(f: Fixture, mode = 'PAN', files = true) {
  const view = await f.read();
  const fields = {
    key: view.key,
    revision: view.revision ?? '',
    requestId: crypto.randomUUID(),
    registrationNumber: 'Fictional private number',
    registrationAuthority: 'Fictional private office',
    taxMode: mode,
    taxRegistrationNumber: '111111111',
  };
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  if (files) {
    data.set('businessRegistration', file('registration'));
    data.set('panCertificate', file('pan'));
    if (mode === 'BOTH') data.set('vatCertificate', file('vat'));
    if (view.evidence?.needsIdentity)
      data.set('representativeIdentity', file('id'));
  }
  return data;
}
async function openAll(f: Fixture) {
  const view = await f.read(reviewer);
  assert.equal(view.evidence?.stage, 'waiting');
  for (const name of view.evidence!.files) {
    const original = await reviewConversionFile(
      f.db,
      f.ctx(reviewer),
      name,
      view.revision,
      confirm,
    );
    assert.equal(original.document.mimeType, 'application/pdf');
    assert.equal(Buffer.from(original.bytes).subarray(0, 4).toString(), '%PDF');
  }
}
function unchanged(f: Fixture) {
  const snapshot = () =>
    [
      'seller_profiles',
      'seller_participation_profiles',
      'seller_registration_intakes',
      'seller_documents',
      'seller_beneficiary_versions',
      'seller_protected_revisions',
      'managed_maker_application_details',
    ].map((t) => f.sqlite.prepare('SELECT * FROM ' + t).all());
  const before = snapshot();
  return () => assert.deepEqual(snapshot(), before);
}
void test('ordinary maker uploads private proof, gets an independent review and activates only after fresh agreement', async () => {
  const f = await conversionFixture(false, true);
  try {
    const { db, ctx, sqlite, objects, sellerId } = f;
    const check = unchanged(f);
    await f.enable();
    assert.equal((await f.read()).evidence?.stage, 'needed');
    const data = await form(f, 'BOTH');
    await sendConversionEvidence(db, ctx(), data);
    await sendConversionEvidence(db, ctx(), data);
    assert.equal(objects.size, 3);
    for (const object of objects.values())
      assert.doesNotMatch(
        Buffer.from(object.body).toString(),
        /Fictional|111111111|PDF/,
      );
    const queue = await conversionQueue(db, {
      ...ctx(reviewer),
      role: reviewer,
      page: 1,
    });
    assert.equal(queue.requests[0].step, 'evidence');
    assert.doesNotMatch(JSON.stringify(queue), /Fictional private|111111111/);
    await assert.rejects(f.act('submit'), /Wait for/);
    await assert.rejects(
      f.act('verifyEvidence', reviewer, verify),
      /Open each/,
    );
    await openAll(f);
    const verification = await f.prepare('verifyEvidence', reviewer, verify);
    await changeConversion(db, ctx(reviewer), verification);
    await changeConversion(db, ctx(reviewer), verification);
    assert.equal((await f.read()).evidence?.stage, 'verified');
    assert.deepEqual((await f.read()).issues, []);
    await assert.rejects(
      f.act('submit', 'owner', { accepted: false }),
      /owner/,
    );
    await f.act('submit');
    check();
    await f.act('approve', reviewer);
    assert.equal((await f.read()).status, 'applied');
    const profile = sqlite.prepare('SELECT * FROM seller_profiles').get()!;
    assert.equal(profile.id, sellerId);
    assert.equal(profile.tax_mode, 'BOTH');
    assert.equal(profile.tax_registration_number, '111111111');
    const intake = sqlite
      .prepare('SELECT * FROM seller_registration_intakes')
      .get()!;
    const docs = JSON.parse(String(intake.documents_json));
    assert.equal(docs.personalPanCertificate.id, 'personal_pan');
    assert.notEqual(docs.panCertificate.id, docs.personalPanCertificate.id);
    for (const name of [
      'businessRegistration',
      'panCertificate',
      'vatCertificate',
    ]) {
      const d = docs[name];
      assert.ok(objects.has(d.objectKey));
      assert.equal(
        sqlite
          .prepare(
            'SELECT status FROM seller_documents WHERE id=? AND seller_id=? AND kind=? AND object_key=?',
          )
          .get(d.id, sellerId, d.kind, d.objectKey)?.status,
        'verified',
      );
    }
    const banks = sqlite
      .prepare(
        'SELECT * FROM seller_beneficiary_versions ORDER BY identity_revision',
      )
      .all();
    assert.equal(banks.length, 2);
    assert.equal(banks[1].details_json, banks[0].details_json);
    assert.equal(banks[1].document_id, banks[0].document_id);
    assert.equal(
      profile.payout_account_reference,
      'BENEFICIARY:' + banks[1].id,
    );
    assert.equal(
      await payoutRegistrationBlocker(db, sellerId, 'registered', Date.now()),
      null,
    );
    assert.doesNotMatch(
      JSON.stringify(
        sqlite
          .prepare(
            "SELECT * FROM audit_logs WHERE action LIKE 'seller.conversion.%'",
          )
          .all(),
      ),
      /Fictional private|111111111/,
    );
  } finally {
    f.sqlite.close();
  }
});

void test('helper never sees private details, downloads or review notes and cancellation drops pending links even with storage offline', async () => {
  const f = await conversionFixture(false, true);
  try {
    const { ctx, db, act, read } = f;
    await f.enable();
    const check = unchanged(f);
    await act('grant', 'owner', { helperId: 'helper' });
    await act('note', 'admin', {
      note: 'Check your certificates before sending.',
    });
    const data = await form(f);
    await assert.rejects(sendConversionEvidence(db, ctx('admin'), data));
    await sendConversionEvidence(db, ctx(), data);
    const rev = (await read()).revision;
    await assert.rejects(
      reviewConversionFile(db, ctx('admin'), 'panCertificate', rev, confirm),
    );
    await assert.rejects(
      reviewConversionFile(db, ctx(), 'panCertificate', rev, confirm),
    );
    await assert.rejects(act('verifyEvidence', 'admin', verify));
    await assert.rejects(
      reviewConversionFile(
        db,
        { ...ctx(reviewer), actorId: f.actorId },
        'panCertificate',
        rev,
        confirm,
      ),
    );
    await assert.rejects(
      reviewConversionFile(
        db,
        ctx(reviewer),
        'personalPanCertificate',
        rev,
        confirm,
      ),
    );
    await act('redoEvidence', reviewer, {
      note: 'Private review comment on the registration.',
    });
    const helper = await read('admin');
    assert.equal(helper.evidence, null);
    assert.deepEqual(helper.history, []);
    assert.doesNotMatch(
      JSON.stringify(helper),
      /Private review|111111111|Fictional private/,
    );
    await assert.rejects(
      reviewConversionFile(db, ctx(reviewer), 'panCertificate', rev, confirm),
    );
    await act('revoke');
    assert.equal(await conversionPanel(db, ctx('admin')), null);
    const updated = await form(f, 'PAN', false);
    updated.set('registrationNumber', 'Corrected registration');
    await sendConversionEvidence(db, ctx(), updated);
    assert.equal(
      (await read(reviewer)).evidence?.details?.registrationNumber,
      'Corrected registration',
    );
    await f.enable(false);
    await assert.rejects(act('verifyEvidence', reviewer, verify), /paused/);
    const missing = { ...ctx(), storage: {} };
    const view = await conversionPanel(db, missing);
    assert.equal(view?.evidence?.stage, 'blocked');
    assert.ok(view?.evidence?.hasSubmission);
    await changeConversion(db, missing, {
      action: 'cancel',
      requestId: crypto.randomUUID(),
      revision: view.revision,
      key: view.key,
    });
    assert.equal((await read()).status, 'cancel');
    assert.equal((await read()).evidence?.hasSubmission, false);
    assert.equal(await conversionPanel(db, ctx(reviewer)), null);
    await f.enable();
    await assert.rejects(
      sendConversionEvidence(db, ctx(), await form(f, 'PAN', false)),
      /Add the registration/,
    );
    check();
  } finally {
    f.sqlite.close();
  }
});

void test('the owner cannot reuse personal or practice proof, submit invalid files or bypass late controls', async () => {
  const f = await conversionFixture(false, true);
  try {
    const { db, ctx, objects } = f;
    await f.enable();
    const check = unchanged(f);
    const data = await form(f, 'BOTH');
    const environment = resolveRuntimeEnvironment({
      runtimeEnvironment: 'test',
    });
    await assert.rejects(
      sendConversionEvidence(db, { ...ctx(), environment }, data),
    );
    await assert.rejects(
      sendConversionEvidence(db, { ...ctx(), actorId: 'helper' }, data),
    );
    await assert.rejects(
      sendConversionEvidence(
        db,
        { ...ctx(), storage: { MEDIA: f.storage.MEDIA } },
        data,
      ),
    );
    data.delete('vatCertificate');
    await assert.rejects(sendConversionEvidence(db, ctx(), data), /VAT/);
    data.set('vatCertificate', file('vat'));
    data.set('panCertificate', 'personal_pan');
    await assert.rejects(sendConversionEvidence(db, ctx(), data), /PDF/);
    data.set(
      'panCertificate',
      new File(['not a PDF'], 'pan.pdf', { type: 'application/pdf' }),
    );
    await assert.rejects(sendConversionEvidence(db, ctx(), data), /PDF/);
    data.set('panCertificate', file('pan'));
    data.set('panCertificateId', 'transition-sample');
    await assert.rejects(sendConversionEvidence(db, ctx(), data), /field/);
    data.delete('panCertificateId');
    data.set('taxRegistrationNumber', '1234');
    await assert.rejects(sendConversionEvidence(db, ctx(), data), /9 digits/);
    data.set('taxRegistrationNumber', '111111111');
    assert.equal(objects.size, 0);
    f.setBeforeBatch(() => f.enable(false));
    await assert.rejects(sendConversionEvidence(db, ctx(), data), /changed/);
    assert.equal(await conversionPanel(db, ctx()), null);
    await f.enable();
    assert.equal((await f.read()).evidence?.stage, 'needed');
    check();
  } finally {
    f.sqlite.close();
  }
});

void test('proof, shop and bank details are checked again before activation and unavailable originals block it', async () => {
  const f = await conversionFixture(false, true);
  try {
    const { db, ctx, sqlite, act, objects } = f;
    await f.enable();
    await sendConversionEvidence(db, ctx(), await form(f));
    await openAll(f);
    await act('verifyEvidence', reviewer, verify);
    await act('submit');
    const check = unchanged(f);
    const pan = [...objects.values()][1];
    const original = pan.body;
    pan.body = original.slice(1);
    await assert.rejects(act('approve', reviewer));
    check();
    pan.body = original;
    f.setBeforeBatch(() => {
      sqlite.exec(
        "UPDATE seller_documents SET valid_until=1 WHERE kind='bank_verification'",
      );
    });
    await assert.rejects(act('approve', reviewer), /changed/);
    assert.equal(
      sqlite.prepare('SELECT tax_mode FROM seller_profiles').get()?.tax_mode,
      'NONE',
    );
    assert.equal(
      sqlite
        .prepare('SELECT COUNT(*) AS total FROM seller_beneficiary_versions')
        .get()?.total,
      1,
    );
    assert.equal(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS total FROM seller_documents WHERE kind='business_registration'",
        )
        .get()?.total,
      0,
    );
  } finally {
    f.sqlite.close();
  }
});

void test('one Super Admin helps, checks proof and records the fee. Missing proof delays the scheduled switch until it can use the same credit', async () => {
  const f = await conversionFixture(true, true);
  try {
    const credit = await conversionBank(f, ['reviewer']);
    await f.enable();
    await f.enable(true, 'conversionPayments');
    await saveConversionFees(f.db, 'reviewer', f.environment, {
      revision: null,
      currentStart: null,
      starts: null,
      fees: { self: 1000, assisted: 2500, waivedShops: [] },
      reason: 'Fictional ordinary maker fee.',
    });
    const queue = async () =>
      (
        await conversionQueue(f.db, {
          ...f.ctx(reviewer),
          role: reviewer,
          page: 1,
        })
      ).requests.map((row) => row.step);
    assert.equal(
      (await f.read()).helpers.filter((h) => h.id === 'reviewer').length,
      1,
    );
    await f.act('grant', 'owner', { helperId: 'reviewer' });
    assert.deepEqual(await queue(), ['grant']);
    const invited = await f.read(reviewer);
    assert.equal(invited.assisting, true);
    assert.equal(invited.agreement, null);
    assert.equal(invited.evidence, null);
    await f.act('note', reviewer, {
      note: 'Use the number on your business papers.',
    });
    assert.deepEqual(await queue(), []);
    await sendConversionEvidence(f.db, f.ctx(), await form(f));
    assert.deepEqual(await queue(), ['evidence']);
    await assert.rejects(
      f.act('verifyEvidence', reviewer, verify),
      /Open each/,
    );
    await openAll(f);
    const checked = await f.prepare('verifyEvidence', reviewer, verify);
    await changeConversion(f.db, f.ctx(reviewer), checked);
    await changeConversion(f.db, f.ctx(reviewer), checked);
    await assert.rejects(
      f.act('submit', 'owner', { accepted: false }),
      /owner/,
    );
    await f.act('submit');
    assert.deepEqual(await queue(), ['submit']);
    assert.equal((await f.read(reviewer)).assisting, false);
    await assert.rejects(
      f.act('note', reviewer, { note: 'Another suggestion.' }),
      /chosen helper/,
    );
    await f.act('approve', reviewer);
    assert.deepEqual(await queue(), ['fee_hold']);
    assert.equal((await f.read()).quote.due, 2500);
    assert.ok((await f.read()).payment?.account);
    const pan = [...f.objects.values()][1],
      original = pan.body;
    pan.body = original.slice(1);
    assert.equal((await f.read()).payment?.account, undefined);
    pan.body = original;
    await assert.rejects(
      credit({ actor: 'reviewer', conflicts: ['reviewer'] }),
      /personal interest/,
    );
    const bank = await credit({ actor: 'reviewer' });
    const effective = Date.now() + 400;
    await f.act('schedule', reviewer, { effective });
    assert.deepEqual(await queue(), ['schedule']);
    await new Promise((resolve) => setTimeout(resolve, 430));
    const run = () =>
      applyDueConversions(
        f.db,
        f.environment,
        Date.now(),
        Date.now() + 10000,
        f.storage,
      );
    pan.body = original.slice(1);
    assert.equal(await run(), 0);
    assert.equal((await f.read()).status, 'schedule');
    pan.body = original;
    assert.equal(await run(), 1);
    assert.equal(await run(), 0);
    assert.equal((await f.read()).status, 'applied');
    assert.deepEqual(await queue(), []);
    assert.equal(
      f.sqlite
        .prepare('SELECT created_by FROM company_money_receipts WHERE id=?')
        .get(bank.id)?.created_by,
      'reviewer',
    );
    assert.equal(
      f.sqlite
        .prepare(
          'SELECT created_by FROM manual_receipt_uses WHERE receipt_id=?',
        )
        .get(bank.id)?.created_by,
      'reviewer',
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM company_receipt_conflicts WHERE receipt_id=? AND user_id='reviewer'",
        )
        .get(bank.id)?.n,
      1,
    );
    assert.equal(
      f.sqlite
        .prepare('SELECT accepted_by FROM seller_agreement_acceptance_history')
        .get()?.accepted_by,
      f.actorId,
    );
    assert.deepEqual(
      f.sqlite
        .prepare(
          "SELECT DISTINCT actor_id FROM audit_logs WHERE action IN ('seller.conversion.note','seller.conversion.verifyEvidence','seller.conversion.fee_hold','seller.conversion.schedule','seller.conversion.applied')",
        )
        .all()
        .map((row) => row.actor_id),
      ['reviewer'],
    );
    assert.equal(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()
        ?.n,
      1,
    );
  } finally {
    f.sqlite.close();
  }
});
