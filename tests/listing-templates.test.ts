import assert from 'node:assert/strict';
import test from 'node:test';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { copyPrivateTemplate, listSellerIntakeStarter } from '../lib/products/intake-starter';
import { getProductWorkspace } from '../lib/products/intake-workspace';
import { movePrivateDraft } from '../lib/products/draft-shelf';
import { productPublicationDraftFixture } from './helpers/product-publication-fixture';

void test('private templates keep only shop-owned details and leave the original and its history alone', async t => {
  const f = await productPublicationDraftFixture('', Date.now() - 60_000, true, undefined, [], {
    brand: 'HillClay', sizeGuide: 'Width 8 cm', dimensions: 'Height 6 cm', sellerSku: 'ORIGINAL-ONLY',
  });
  t.after(() => f.dispose());
  assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''));
  const { db, ctx, attached } = f;
  const current = () => getProductWorkspace(db, ctx.actorId, attached.id);
  const original = await current();
  const draftCount = () => f.sqlite.prepare('SELECT count(*) AS n FROM product_intake_drafts').get()?.n;
  const command = (requestId: string) => ({ ...ctx, requestId, expectedRevision: String(attached.revision), now: Date.now() });
  const copy = (requestId: string) => copyPrivateTemplate(db, command(requestId), 'registered', attached.id);
  const policy = async (key: 'listingTemplates' | 'sizeGuideLibrary', mode: 'selected' | 'paused' | 'on', shops: string[] = []) => {
    const { setting } = await readControl(db, key);
    await saveControl(db, 'reviewer', { key, rule: { mode, shops, checks: [] }, reason: 'Check who may copy private drafts',
      revision: setting.revision, starts: null, currentStart: null });
  };
  await policy('listingTemplates', 'selected', ['maker']);
  await assert.rejects(copy('paused-template'), /paused/);
  assert.equal((await listSellerIntakeStarter(db, ctx.actorId, 'registered')).templates, false);
  await policy('listingTemplates', 'selected', ['registered']);
  await assert.rejects(copyPrivateTemplate(db, command('other-shop-copy'), 'maker', attached.id), /unavailable/);
  await assert.rejects(copyPrivateTemplate(db, { ...command('other-owner-copy'), actorId: 'foreign' }, 'registered', attached.id));
  await assert.rejects(copyPrivateTemplate(db, { ...command('old-page-copy'), expectedRevision: String(attached.revision - 1) }, 'registered', attached.id));
  const fresh = await copy('template-approved');
  assert.notEqual(fresh.id, attached.id);
  const saved = await getProductWorkspace(db, ctx.actorId, fresh.id);
  assert.equal(saved.revision, 0);
  assert.equal(saved.categoryId, original.categoryId);
  assert.equal(saved.answers.descriptionEn, original.answers.descriptionEn);
  assert.equal(saved.answers.brand, 'HillClay');
  assert.equal(saved.answers.sizeGuide, 'Width 8 cm');
  assert.equal(saved.answers.dimensions, 'Height 6 cm');
  for (const key of ['nameEn', 'sellerSku', 'price', 'inventoryQuantity'] as const) {
    assert.ok(original.answers[key]);
    assert.equal(saved.answers[key], undefined);
  }
  assert.deepEqual(saved.offers, { axes: [], offers: [] });
  assert.deepEqual(saved.privateReview, {});
  assert.deepEqual(saved.mediaIds, []);
  assert.deepEqual(saved.uploads, []);
  assert.equal(saved.case, null);
  assert.equal(saved.publication, null);
  assert.deepEqual(await current(), original);
  await policy('sizeGuideLibrary', 'paused');
  const blank = await copy('template-no-guides');
  const noGuide = await getProductWorkspace(db, ctx.actorId, blank.id);
  assert.equal(noGuide.answers.sizeGuide, undefined);
  assert.equal(noGuide.answers.dimensions, undefined);
  assert.equal(noGuide.answers.brand, 'HillClay');
  const total = draftCount();
  const control = await readControl(db, 'listingTemplates');
  f.setBeforeBatch(() => void f.sqlite.prepare('UPDATE marketplace_settings SET value=? WHERE "key"=?').run(
    JSON.stringify({ ...control.setting, revision: 'race', rule: { mode: 'paused', shops: [], checks: [] } }), 'control:listingTemplates'));
  await assert.rejects(copy('pause-during-copy'));
  assert.equal(draftCount(), total);
  assert.deepEqual(await copy('template-approved'), fresh);
  await policy('listingTemplates', 'on');
  f.setBeforeBatch(async () => { await movePrivateDraft(db, command('put-original-aside'), 'registered', attached.id, 'put_aside'); });
  await assert.rejects(copy('moved-during-copy'));
  assert.equal(draftCount(), total);
  assert.ok((await current()).putAside);
  await assert.rejects(copyPrivateTemplate(db, { ...command('moved-original'), expectedRevision: String((await current()).revision) },
    'registered', attached.id));
  assert.deepEqual(await copy('template-approved'), fresh);
  assert.equal(draftCount(), total);
});
