import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { controlStatus } from '../lib/control-centre/operational-status';
import { hasDiscoveryStorage } from '../lib/catalog/gift-seasons';
import { packedWeightSchemaAvailable } from '../lib/shipping/packed-weight-storage';
import {
  fixture,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { custodyFixture } from './helpers/parcel-custody-fixture';

const change = {
  revision: null,
  currentStart: null,
  starts: null,
  reason: 'Check the new setting in a fictional shop.',
  rule: { mode: 'on', checks: [], shops: [] },
};
async function direct(body: Record<string, unknown>) {
  const { POST } = await import('../app/api/admin/control-centre/route');
  return POST(post('/api/admin/control-centre', body, state.actor));
}
async function setup(db: D1Database) {
  const { operationalSetup } =
    await import('../lib/control-centre/operational-setup');
  return operationalSetup(db, { HASTABAZAAR_RUNTIME_ENV: 'local_staging' });
}

void test('a last bin closed before save or before a scheduled start blocks new storage until reopened', async (t) => {
  const f = await custodyFixture();
  state.actor = 'owner';
  state.db = f.db;
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  const key = 'warehouseCustody';
  const starts = Date.now() + 3600000;
  const choice = {
    ...change,
    key,
    starts,
    rule: { ...change.rule, mode: 'selected', shops: ['seller-a'] },
  };
  const refused = await direct(choice);
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /open site and bin/);
  await f.add('North', 'A1');
  const setBin = async (enabled: boolean) => {
    const { bins, revision } = await f.read();
    return f.store({
      action: 'location',
      requestId: crypto.randomUUID(),
      placeId: bins[0].id,
      site: bins[0].site,
      bin: bins[0].bin,
      expected: revision,
      confirmed: true,
      enabled,
    });
  };
  const batch = f.db.batch.bind(f.db);
  f.db.batch = async (statements) => {
    f.db.batch = batch;
    await setBin(false);
    return batch(statements);
  };
  await assert.rejects(saveControl(f.db, state.actor, choice), /changed/);
  assert.equal((await controlPanel(f.db)).history.length, 0);
  await setBin(true);
  const saved = await direct(choice);
  assert.equal(saved.status, 200, await saved.text());
  const { settings } = await controlPanel(f.db);
  const preview = async (at: number, shop: string) =>
    controlStatus(settings, key, at, await setup(f.db), shop, 'Super Admin');
  assert.equal((await preview(starts - 1, 'seller-a')).status, 'Unavailable');
  await setBin(false);
  assert.equal((await preview(starts, 'seller-a')).status, 'Check setup');
  assert.equal((await preview(starts, 'seller-b')).status, 'Unavailable');
  await setBin(true);
  assert.equal((await preview(starts, 'seller-a')).status, 'Allowed');
  assert.equal((await direct(choice)).status, 409);
  assert.equal((await controlPanel(f.db)).history.length, 1);
});

void test('missing weight and season records block activation but keep pause, ordinary occasions and scanning available', async (t) => {
  const f = await fixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  // fixture() checks all attached databases are in memory.
  if (!(await hasDiscoveryStorage(f.db)))
    f.sqlite.exec(readFileSync('drizzle/0169_occasion_discovery.sql', 'utf8'));
  if (!(await packedWeightSchemaAvailable(f.db)))
    f.sqlite.exec(
      readFileSync('drizzle/0168_packed_parcel_weight.sql', 'utf8'),
    );
  const starts = Date.now() + 3600000;
  const key = 'parcelHandover';
  const allow = {
    ...change,
    key,
    starts,
    rule: { ...change.rule, mode: 'selected', shops: ['registered'] },
  };
  assert.equal((await direct(allow)).status, 200);
  const { settings } = await controlPanel(f.db);
  const ready = await setup(f.db);
  assert.equal(
    controlStatus(settings, key, starts, ready, 'registered', 'Seller').status,
    'Allowed',
  );
  assert.equal(
    controlStatus(settings, 'seasonalGifts', starts, ready).status,
    'Allowed',
  );
  // Simulate a later outage without altering any order or gift data.
  const prepare = f.db.prepare.bind(f.db);
  f.db.prepare = (sql) =>
    /PRAGMA table_info\((seller_parcel_weights|occasion_discovery)\)/i.test(sql)
      ? prepare('PRAGMA table_info(missing_records)')
      : prepare(sql);
  const unavailable = await setup(f.db);
  const receipt = controlStatus(
    settings,
    key,
    starts,
    unavailable,
    'registered',
    'Seller',
  );
  assert.equal(receipt.status, 'Check setup');
  assert.match(receipt.detail, /weight records/);
  assert.equal(
    controlStatus(settings, 'parcelCodes', starts, unavailable).status,
    'Allowed',
  );
  assert.equal(
    controlStatus(settings, 'gifts', starts, unavailable).status,
    'Allowed',
  );
  assert.equal(
    controlStatus(
      settings,
      'seasonalGifts',
      starts,
      unavailable,
      undefined,
      'Customer',
    ).status,
    'Check setup',
  );
  const pause = { ...change.rule, mode: 'paused' };
  for (const feature of [key, 'seasonalGifts'] as const) {
    const result = await direct({
      ...change,
      key: feature,
      rule: pause,
      currentStart: settings[feature].planned?.at ?? null,
      revision: settings[feature].revision,
    });
    assert.equal(result.status, 200, await result.text());
    const { settings: paused } = await controlPanel(f.db);
    const rejected = await direct({
      ...change,
      key: feature,
      revision: paused[feature].revision,
    });
    assert.equal(rejected.status, 409);
    assert.match(
      await rejected.text(),
      feature === key ? /weight records/ : /gift season records/,
    );
  }
  f.db.prepare = prepare;
  const after = await controlPanel(f.db, starts);
  assert.equal(after.settings[key].rule.mode, 'paused');
  assert.equal(after.settings.seasonalGifts.rule.mode, 'paused');
  assert.equal(after.history.length, 3);
});
