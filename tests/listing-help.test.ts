import assert from 'node:assert/strict';
import test from 'node:test';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import {
  getProductIntakeReview, getProductWorkspace, proposeProductIntakeChanges, saveProductWorkspace,
  submitProductIntake, triageProductIntake,
} from '../lib/products/intake-workspace';
import { productPublicationDraftFixture } from './helpers/product-publication-fixture';
import { publishedOfferFixture } from './helpers/public-offer-fixture';

async function policy(db: D1Database, mode: 'on' | 'selected' | 'paused', shops: string[] = [], starts: number | null = null) {
  const key = 'listingHelp';
  const { setting } = await readControl(db, key);
  await saveControl(db, 'reviewer', { key, rule: { mode, shops, checks: [] },
    reason: 'Check which shops can start a help request.', revision: setting.revision,
    starts, currentStart: setting.planned?.at ?? null });
}

void test('a help pause covers incomplete submissions, preserves review and allows earlier requests and staff replies', async t => {
  const f = await productPublicationDraftFixture('', Date.now() - 60_000, true);
  t.after(() => f.dispose());
  const { db, ctx, attached } = f;
  const blank = await saveProductWorkspace(db, { ...ctx, requestId: 'blank-help-draft' }, {
    sellerId: 'registered', draftId: null, categoryId: null, answers: {}, offers: { axes: [], offers: [] }, privateReview: {}, mediaIds: [],
  });
  const workspace = () => getProductWorkspace(db, ctx.actorId, blank.id);
  const ask = (intent: 'help' | 'review') => submitProductIntake(db,
    { ...ctx, requestId: 'send-blank-' + intent, expectedRevision: String(blank.revision) },
    { draftId: blank.id, versionId: blank.versionId, intent, note: 'Which category should I use?' });
  assert.ok(!(await workspace()).helpPaused);
  await policy(db, 'selected', ['maker']);
  assert.ok((await workspace()).helpPaused);
  await assert.rejects(ask('help'), /listing help are paused/);
  await assert.rejects(ask('review'), /listing help are paused/);
  await policy(db, 'selected', ['registered']);
  f.setBeforeBatch(async () => { await policy(db, 'paused'); });
  await assert.rejects(ask('help'));
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM product_intake_cases').get()?.n, 0);
  await policy(db, 'on');
  const sent = await ask('help');
  await policy(db, 'paused');
  assert.deepEqual(await ask('help'), sent);
  assert.ok(!(await workspace()).helpPaused);
  const reply = await triageProductIntake(db, {
    actorId: 'reviewer', requestId: 'reply-to-shop', expectedRevision: String(sent.revision), now: Date.now(),
  }, { caseId: sent.caseId, versionId: sent.versionId, outcome: 'needs_information',
    sellerMessage: 'Tell us what material you used to make this cup.' });
  const update = await submitProductIntake(db,
    { ...ctx, requestId: 'reply-with-material', expectedRevision: String(blank.revision), now: Date.now() },
    { draftId: blank.id, versionId: blank.versionId, intent: 'help', note: 'I used clay.',
      expectedCaseId: sent.caseId, expectedCaseRevision: String(reply.revision) });
  assert.equal(update.caseId, sent.caseId);
  const reviewed = await submitProductIntake(db,
    { ...ctx, requestId: 'regular-review', expectedRevision: String(attached.revision) },
    { draftId: attached.id, versionId: attached.versionId, intent: 'review', note: '' });
  assert.equal(reviewed.state, 'submitted');
  await assert.rejects(submitProductIntake(db,
    { ...ctx, requestId: 'replace-review', expectedRevision: String(attached.revision) },
    { draftId: attached.id, versionId: attached.versionId, intent: 'help', note: 'New question',
      expectedCaseId: reviewed.caseId, expectedCaseRevision: String(reviewed.revision) }), /listing help are paused/);
  const starts = Date.now() + 300_000;
  await policy(db, 'on', [], starts);
  const before = await readControl(db, 'listingHelp', 'registered', starts - 1);
  assert.equal(before.enabled, false);
  assert.equal((await readControl(db, 'listingHelp', 'registered', starts)).enabled, true);
  await policy(db, 'paused');
  await assert.rejects(db.batch(before.guards()));
  assert.equal((await readControl(db, 'listingHelp', 'registered', starts + 1)).enabled, false);
});

void test('staff cannot start a new help case from a closed review during a pause', async t => {
  const f = await publishedOfferFixture();
  t.after(() => f.dispose());
  const { db, sent } = f;
  const read = () => getProductIntakeReview(db, 'reviewer', sent.caseId);
  const source = await read();
  assert.equal(source.canCorrectForSeller, true);
  const request = () => proposeProductIntakeChanges(db,
    { actorId: 'reviewer', requestId: 'seller-calls-for-help', expectedRevision: String(source.revision), now: Date.now() },
    { caseId: sent.caseId, versionId: source.versionId, sellerRequested: true, patch: { answers: { countryOfOrigin: 'Nepal' } },
      sourceNote: 'The seller confirmed the country of origin by phone.' });
  await policy(db, 'paused');
  assert.equal((await read()).canCorrectForSeller, false);
  await assert.rejects(request(), /listing help are paused/);
  await policy(db, 'on');
  const accepted = await request();
  assert.ok(accepted.correctionCaseId);
  await policy(db, 'paused');
  assert.deepEqual(await request(), accepted);
  assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM product_intake_cases').get()?.n, 2);
});
