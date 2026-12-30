import assert from 'node:assert/strict';
import test from 'node:test';
import { giftSeasonFixture } from './helpers/gift-season-fixture';
import { readDiscoveryReport } from '../lib/catalog/discovery-report';
import { arrangeOccasions, readSeasonSettings } from '../lib/catalog/gift-seasons';
import { readDiscoveryOccasions } from '../lib/catalog/taxonomy-discovery';
import { listActiveOccasions, listPublishedProducts } from '../lib/db/repositories/products';
import { listManagedTaxonomy } from '../lib/db/repositories/catalog-admin';
import { recordTrafficEvent } from '../lib/db/repositories/analytics';
import { saveControl } from '../lib/control-centre/management';

const pause = { revision: null, currentStart: null, reason: 'Pause gift seasons for this test', starts: null,
  rule: { mode: 'paused', checks: [], shops: [] } };

void test('the catalogue form previews the same active bilingual choices as sellers, full directory and shop filters', async t => {
  const f = await giftSeasonFixture(t);
  const { season } = f.body;
  f.runtime.giftStaff.role = 'admin';
  assert.equal((await f.post(f.body)).status, 403);
  f.runtime.giftStaff.role = 'super_admin';
  assert.equal((await f.post(f.body, 'foreign')).status, 403);
  for (const bad of [{ until: season.from }, { from: '' }, { english: '<wrong>' }, { order: '-1' }, { reason: '' }])
    assert.equal((await f.post({ ...f.body, season: { ...season, ...bad } })).status, 409);
  const saved = await f.post(f.body);
  assert.equal(saved.status, 201, await saved.clone().text());
  const at = Date.parse('2026-09-01T09:00:00+05:45');
  const until = Date.parse('2026-10-01T09:00:00+05:45');
  const rows = (await listManagedTaxonomy(f.db)).occasions;
  const entry = rows.find(row => row.id === 'fest')!;
  assert.equal(entry.nameNe, 'चाडपर्व');
  const active = await listActiveOccasions(f.db);
  assert.ok(active.some(row => row.nameEn === 'Seasonal Festival' && row.nameNe === entry.nameNe));
  assert.ok(active.every(row => row.id !== 'hidden-season'));
  const shop = await arrangeOccasions(f.db, active, at);
  assert.deepEqual(shop.inSeason.map(row => row.slug), [entry.slug]);
  assert.equal(shop.groups[0].name, 'Festivals · पर्व');
  assert.deepEqual((await arrangeOccasions(f.db, active, at - 1)).inSeason, []);
  assert.deepEqual((await arrangeOccasions(f.db, active, until)).inSeason, []);
  assert.equal((await readDiscoveryOccasions(f.db, at)).featured?.nameEn, entry.nameEn);
  assert.ok((await listPublishedProducts(f.db, { occasionSlugs: [entry.slug] })).some(product => product.id === f.productId));
  assert.equal((await f.post({ ...f.body, idempotencyKey: crypto.randomUUID() })).status, 409);
  const changed = { ...f.body, expectedUpdatedAt: entry.updatedAt, idempotencyKey: crypto.randomUUID(),
    season: { ...season, from: '', until: '' } };
  assert.equal((await f.post(changed)).status, 201);
  assert.equal((await f.post(f.body)).status, 201);
  assert.equal((await readSeasonSettings(f.db))!.changes.length, 2);
  assert.deepEqual((await arrangeOccasions(f.db, active, at)).inSeason, []);
  const now = Date.now();
  await saveControl(f.db, 'reviewer', { ...pause, key: 'seasonalGifts', starts: now + 400 });
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.deepEqual((await arrangeOccasions(f.db, active, Date.now())).groups, []);
  assert.equal((await f.post(changed)).status, 201);
  const latest = (await listManagedTaxonomy(f.db)).occasions.find(row => row.id === 'fest')!;
  assert.equal((await f.post({ ...f.body, expectedUpdatedAt: latest.updatedAt, idempotencyKey: crypto.randomUUID() })).status, 409);
  assert.ok((await listActiveOccasions(f.db)).some(row => row.id === 'fest'));
});

void test('season control change during the catalogue transaction rolls back the name, dates and receipt together', async t => {
  const f = await giftSeasonFixture(t);
  f.sqlite.exec(`CREATE TRIGGER pause_season AFTER INSERT ON occasion_discovery BEGIN
    INSERT INTO marketplace_settings(key,value,updated_by,updated_at)
    VALUES ('control:seasonalGifts','{"revision":"race","rule":{"mode":"paused","shops":[],"checks":[]},"planned":null}','reviewer',1);
  END`);
  const reply = await f.post(f.body);
  assert.equal(reply.status, 409, await reply.clone().text());
  assert.equal(f.sqlite.prepare("SELECT name_en FROM occasions WHERE id='fest'").get()?.name_en, 'Test Festival');
  assert.equal((await readSeasonSettings(f.db))!.changes.length, 0);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM occasion_discovery WHERE occasion_id='fest'").get()!.n, 0);
});

void test('discovery uses allowed retained aggregate views only and suppresses small groups, disabled reports and hidden products', async t => {
  const f = await giftSeasonFixture(t);
  const now = Date.now();
  await assert.rejects(() => readDiscoveryReport(f.db, 'customer', now));
  assert.deepEqual(await readDiscoveryReport(f.db, 'reviewer', now), { state: 'paused' });
  const policy = { enabled: true, retentionDays: 30, excludedEmailDomains: [], excludedPathPrefixes: ['/shop'] };
  f.sqlite.prepare(`INSERT INTO business_setting_versions(
    id,setting_key,version,value_json,status,revision,change_control,effective_from,
    reason,created_by,created_at,published_by,published_at,last_request_id
  ) VALUES ('report-policy','first_party_analytics_policy',1,?,'published',1,'simple',1,
    'Use a fictional analytics policy','reviewer',1,'reviewer',1,'report-policy')`).run(JSON.stringify(policy));
  const log = (session: number, path: string, at = now) => recordTrafficEvent(f.db, {
    tokenHash: String(session).padStart(64, '0'), path, now: at, policy: { ...policy, excludedPathPrefixes: [] },
    eventType: path.startsWith('/products/') ? 'product_view' : 'page_view', entityKey: path.startsWith('/products/') ? f.slug : null,
  });
  for (let index = 1; index <= 5; index++) {
    await log(index, '/shop');
    await log(index, '/occasions');
    await log(index, '/products/' + f.slug);
    if (index < 5) await log(index, '/categories');
  }
  await log(6, '/categories', now + 1000);
  await log(2, '/categories', now - 120000);
  await log(6, '/products/other');
  const report = await readDiscoveryReport(f.db, 'reviewer', now);
  assert.ok(report?.state === 'active');
  assert.deepEqual(report.directories.map(row => row.path), ['/occasions']);
  assert.equal(report.occasions.find(row => row.nameEn === 'Test Festival')?.views, 5);
  assert.doesNotMatch(JSON.stringify(report), /token_hash|session_id|gift-seasons.test|private holiday|\/products\//i);
  f.sqlite.prepare("UPDATE products SET status='draft' WHERE id=?").run(f.productId);
  const after = await readDiscoveryReport(f.db, 'reviewer', now);
  assert.ok(after?.state === 'active');
  assert.deepEqual(after.occasions, []);
  await saveControl(f.db, 'reviewer', { ...pause, key: 'discoveryReports' });
  assert.equal(await readDiscoveryReport(f.db, 'reviewer'), null);
});
