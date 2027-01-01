import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { securityDatabase } from './helpers/security-database';
import { readControl, matchesPackingList } from '../lib/control-centre/access';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import {
  parseRule,
  needsConfirmation,
  prerequisites,
  initialRule,
  featureKeys,
  features,
} from '../lib/control-centre/features';
import {
  businessSettingKeys,
  type BusinessSettingKey,
} from '../lib/configuration/types';
import {
  affectedShops,
  controlStatus,
  setupNote,
} from '../lib/control-centre/operational-status';
import {
  directory,
  directoryUpdate,
  updateNames,
} from '../lib/control-centre/directory';
import { adminNavigation } from '../lib/admin/navigation';
import { adminSections } from '../components/admin/admin-sections';

const context = { actor: 'owner', db: null as D1Database | null };
Object.assign(globalThis, { controlTest: context });
registerHooks({
  resolve(specifier, ctx, next) {
    const mocks: Record<string, string> = {
      'cloudflare:workers':
        'export const env={get DB(){return globalThis.controlTest.db}}',
      '@/lib/auth/staff': `export class StaffAuthorizationError extends Error {status=403}
      export function requireStaffApi(_,input) {
        const actor=globalThis.controlTest.actor;
        if(input.intendedActorId!==actor) throw new StaffAuthorizationError('Account changed');
        return {id:actor,role:actor==='owner'?'super_admin':'admin'};
      }`,
    };
    return mocks[specifier]
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier]),
          shortCircuit: true,
        }
      : next(specifier, ctx);
  },
});
function makeDatabase() {
  const f = securityDatabase();
  f.sqlite
    .exec(`CREATE TABLE staff_permission_profiles (user_id TEXT PRIMARY KEY,permissions_json TEXT);
    CREATE TABLE staff_permission_guards(id TEXT PRIMARY KEY,valid INTEGER CHECK(valid=1));
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY,actor_id TEXT,action TEXT,subject_type TEXT,
      subject_id TEXT,reason TEXT,previous_json TEXT,next_json TEXT,created_at INTEGER);
    CREATE TABLE orders(id TEXT PRIMARY KEY,status TEXT);
    CREATE TABLE product_reviews(id TEXT PRIMARY KEY);
    CREATE TABLE products(packed_weight_grams INTEGER);
    CREATE TABLE seller_parcel_weights(order_id,seller_id,weight_grams,item_count,recorded_by,request_id,recorded_at);
    CREATE TABLE occasion_discovery(occasion_id,group_name,group_sort_order,season_starts_at,season_ends_at);
    CREATE TABLE order_items(order_id TEXT,seller_id TEXT,fulfillment_status TEXT);
    INSERT INTO orders VALUES ('active','packing'),('past','delivered');
    INSERT INTO order_items VALUES ('active','one','packing'),('active','one','packing'),('past','two','delivered');
    CREATE TABLE seller_profiles(id TEXT PRIMARY KEY,trading_name TEXT);
    INSERT INTO seller_profiles VALUES ('one','Sunrise'),('two','Sunset');
    INSERT INTO users VALUES ('owner','owner','owner@example.test','Owner','active',0),
      ('operator','operator','admin@example.test','Operator','active',0);
    INSERT INTO user_roles VALUES ('owner','super_admin'),('operator','admin');
    INSERT INTO marketplace_settings VALUES ('storage:parcel-bins',
      '{"revision":"sample","bins":[{"id":"one","site":"North","bin":"A1","enabled":true}]}','owner',1);`);
  context.db = f.db;
  return f;
}
void test('each default can be edited, with separate fields for each feature', () => {
  for (const key of featureKeys) {
    const choice = initialRule(key);
    const parsed = parseRule(key, JSON.parse(JSON.stringify(choice)));
    assert.deepEqual(parsed, choice, key);
    if (key !== 'warehouseBilling')
      assert.throws(
        () => parseRule(key, { ...choice, storageFeePaisa: 100 }),
        RangeError,
        key,
      );
  }
  for (const storageFeePaisa of [-1, 1.1, 1000001, null])
    assert.throws(() =>
      parseRule('warehouseBilling', {
        ...initialRule('warehouseBilling'),
        storageFeePaisa,
      }),
    );
  assert.throws(() =>
    parseRule('bulkBooking', {
      ...initialRule('bulkBooking'),
      superAdminOnly: 'false',
    }),
  );
  assert.throws(() =>
    parseRule('bulkBooking', { ...initialRule('bulkBooking'), batchLimit: 21 }),
  );
  assert.match(setupNote('shopAnalytics', { analytics: false })!, /paused/);
  assert.match(
    setupNote('ncmWeights', {
      shipping: { weights: false, couriers: 1, returns: true },
    })!,
    /weight/,
  );
});
void test('a delivery budget is checked again if another order spends money before approval', async () => {
  const f = makeDatabase();
  try {
    const now = Date.now();
    f.sqlite
      .exec(`ALTER TABLE orders ADD COLUMN delivery_rate_snapshot_json TEXT;
    CREATE TABLE order_delivery_shipment_allocations(order_id TEXT,allocation_source TEXT,shipment_ordinal INTEGER);
    UPDATE orders SET delivery_rate_snapshot_json='{"subsidy":{"amountPaisa":7500}}';
    INSERT INTO order_delivery_shipment_allocations VALUES('past','platform-delivery-offer-v1',1),('past','platform-delivery-offer-v1',2);
    INSERT INTO marketplace_settings VALUES('delivery:funding-cursor','past','owner',10);`);
    const key = 'deliverySubsidy';
    const rule = {
      ...initialRule(key),
      mode: 'on' as const,
      deliveryCapRs: 100,
      deliveryBudgetRs: 175,
    };
    const proposal = {
      ...pause,
      key,
      rule,
      reason: 'Check the full remaining discount',
    };
    await assert.rejects(
      saveControl(f.db, 'owner', proposal, now, [], false),
      /review steps/,
    );
    await saveControl(f.db, 'owner', proposal, now, [], true);
    const request = (await controlPanel(f.db, now + 1)).requests[0];
    assert.equal(request.change.key, key);
    f.sqlite
      .exec(`INSERT INTO order_delivery_shipment_allocations VALUES('active','platform-delivery-offer-v1',1);
    UPDATE marketplace_settings SET value='active' WHERE key='delivery:funding-cursor';`);
    const review = {
      id: request.id,
      key,
      decision: 'approve',
      reason: 'Check remaining total',
    };
    await assert.rejects(
      saveControl(f.db, 'owner', review, now + 2),
      /full discount/,
    );
    f.sqlite.exec("INSERT INTO user_roles VALUES('operator','super_admin')");
    await assert.rejects(
      saveControl(f.db, 'operator', review, now + 2),
      /full discount/,
    );
    assert.equal((await readControl(f.db, key)).enabled, false);
    assert.match(
      setupNote(
        key,
        { deliveryFunding: { orders: 2, spentPaisa: 15000 } },
        now + 2,
        rule,
      )!,
      /full discount/,
    );
    assert.equal(
      (await controlPanel(f.db, now + 3)).requests[0].id,
      request.id,
    );
  } finally {
    f.dispose();
  }
});
const pause = {
  key: 'orders',
  revision: null,
  currentStart: null,
  starts: null,
  reason: 'Test checkout pause',
  rule: { mode: 'paused', shops: [], checks: [] },
};
void test('the directory covers updates 1–14 and links to existing tools without exposing Super Admin controls', () => {
  const routes = new Set(
    adminNavigation('super_admin').map((link) => link.href),
  );
  assert.equal(routes.has('/admin/control-centre'), true);
  assert.equal(
    adminSections('admin', ['business_settings.manage']).some((s) =>
      s.tabs.some((t) => t.href === '/admin/control-centre'),
    ),
    false,
  );
  for (const group of directory)
    for (const [, url, keywords, updates] of group.links) {
      assert.ok(routes.has(url.split('?')[0]), url);
      assert.match(keywords, /[\u0900-\u097F]/);
      assert.ok(updates.length && updates.every((u) => group.updates.includes(u)), url);
    }
  assert.deepEqual(
    new Set(directory.flatMap((group) => group.updates)),
    new Set(Array.from({ length: 14 }, (_, i) => i + 1)),
  );
  assert.deepEqual(
    new Set(Object.keys(updateNames).map(Number)),
    new Set(featureKeys.map((k) => features[k].update)),
  );
  for (const bad of ['0', '1.5', ' 6', 'constructor', ['1'], undefined])
    assert.equal(directoryUpdate(bad), undefined);
  for (let update = 1; update <= 14; update++) {
    assert.equal(directoryUpdate(String(update)), update);
    assert.ok(
      featureKeys.some((key) => features[key].update === update),
      'Missing working control for Update ' + update,
    );
  }
  for (const key of featureKeys)
    assert.ok(
      directory.some(
        (g) =>
          g.area === features[key].area &&
          g.updates.includes(features[key].update),
      ),
      key,
    );
});
void test('registration limits and unavailable visit settings keep the right next step', async () => {
  const f = makeDatabase();
  try {
    const { settings } = await controlPanel(f.db);
    const hosted = { conversions: false, practiceRegistrations: false };
    const help = controlStatus(settings, 'conversionAssistance', 10, hosted);
    assert.equal(help.status, 'Unavailable');
    assert.equal(help.parent, 'sellerConversion');
    assert.match(help.detail, /Registered shop activation/);
    assert.match(help.detail, /Only the live site/);
    // The fixture has no business_setting_versions table.
    const { operationalSetup } =
      await import('../lib/control-centre/operational-setup');
    const missing = await operationalSetup(f.db, {});
    assert.equal(missing.analytics, null);
    for (const key of ['shopAnalytics', 'discoveryReports'] as const) {
      const paused = controlStatus(settings, key, 10, { analytics: false });
      assert.equal(paused.status, 'Check setup');
      assert.match(paused.detail, /visit counting is off/);
      const failed = controlStatus(settings, key, 10, missing);
      assert.equal(failed.status, 'Check setup');
      assert.match(failed.detail, /could not check/);
      assert.doesNotMatch(failed.detail, /paused|counting is off/);
      assert.equal(
        controlStatus(settings, key, 10, { analytics: true }).status,
        'Allowed',
      );
    }
  } finally {
    f.dispose();
    context.db = null;
  }
});
void test('operator status shows blocked shops, missing setup and scheduled changes at the effective time', async () => {
  const f = makeDatabase();
  try {
    const { settings } = await controlPanel(f.db);
    const status = (key: keyof typeof features, at = 10, shop?: string) =>
      controlStatus(settings, key, at, { proofKeys: false }, shop);
    const on = { mode: 'on' as const, shops: [], checks: [] };
    for (const key of ['makerRequests', 'upgradeAssistance'] as const) {
      const unavailable = controlStatus(settings, key, 10, {
        practiceRegistrations: false,
        conversions: false,
      });
      assert.equal(unavailable.status, 'Check setup');
      assert.match(unavailable.detail, /unavailable here/);
      assert.match(unavailable.detail, /local preview/);
      assert.match(unavailable.detail, /sample details only/);
      if (key === 'upgradeAssistance')
        assert.match(unavailable.detail, /owner can invite staff/);
      assert.equal(
        controlStatus(settings, key, 10, {
          practiceRegistrations: true,
          conversions: false,
        }).status,
        'Allowed',
      );
      assert.equal(
        controlStatus(settings, key, 10, {
          practiceRegistrations: false,
          conversions: true,
        }).status,
        'Check setup',
      );
    }
    settings.sellerConversion.rule = on;
    const registration = (registrationUploads: boolean) =>
      controlStatus(settings, 'sellerConversion', 10, {
        conversions: true,
        registrationUploads,
      });
    assert.equal(registration(false).status, 'Check setup');
    assert.match(registration(false).detail, /private storage/);
    assert.equal(registration(true).status, 'Allowed');
    assert.match(
      setupNote('sellerConversion', {
        conversions: false,
        practiceRegistrations: false,
      })!,
      /Only the live site/,
    );
    settings.proofMaintenance.rule = on;
    assert.equal(status('proofMaintenance').status, 'Check setup');
    settings.combinedShipping.rule = on;
    settings.warehouseCustody.rule = { ...on, mode: 'paused' };
    assert.equal(status('combinedShipping').parent, 'warehouseCustody');
    assert.equal(status('combinedShipping').status, 'Unavailable');
    settings.warehouseCustody.planned = {
      at: 20,
      rule: { ...on, mode: 'selected', shops: ['shop-a'] },
    };
    assert.match(status('combinedShipping', 20).detail, /at least two shops/);
    assert.equal(
      status('combinedShipping', 20, 'shop-a').status,
      'Unavailable',
    );
    settings.warehouseCustody.planned.rule.shops.push('shop-c');
    assert.equal(status('combinedShipping', 20).status, 'Choose a shop');
    assert.equal(
      status('combinedShipping', 20, 'shop-b').status,
      'Unavailable',
    );
    assert.equal(status('combinedShipping', 20, 'shop-a').status, 'Allowed');
    settings.warehouseInventory.rule = {
      ...on,
      mode: 'selected',
      shops: ['shop-b'],
    };
    assert.match(status('warehouseInventory', 20).detail, /No shop/);
    settings.warehouseInventory.rule = {
      ...on,
      mode: 'selected',
      shops: ['shop-a'],
    };
    assert.equal(status('warehouseInventory', 20, 'shop-a').status, 'Allowed');
    settings.cartSelection.rule = on;
    settings.splitCheckout.rule = on;
    settings.orders.rule = { ...on, mode: 'paused' };
    assert.equal(status('splitCheckout').parent, 'orders');
    assert.equal(status('cartSelection').status, 'Allowed');
  } finally {
    f.dispose();
    context.db = null;
  }
});
void test('change counts follow shop access and setup at the proposed time', async () => {
  const f = makeDatabase();
  try {
    const panel = await controlPanel(f.db);
    const settings = panel.settings;
    const key = 'parcelHandover';
    settings[key].rule = { ...initialRule(key), mode: 'on' };
    const paused = { ...initialRule(key), mode: 'paused' as const };
    settings.packingSlips.planned = {
      at: 20,
      rule: {
        ...initialRule('packingSlips'),
        mode: 'selected',
        shops: ['one'],
      },
    };
    assert.equal(affectedShops(panel, key, paused, 19).changed, 2);
    assert.deepEqual(affectedShops(panel, key, paused, 20), {
      changed: 1,
      packing: 1,
    });
    settings.parcelCodes.planned = { at: 30, rule: paused };
    assert.equal(affectedShops(panel, key, paused, 30).changed, 0);
    const revised = { ...initialRule('draftRemoval'), recoveryDays: 14 };
    assert.equal(affectedShops(panel, 'draftRemoval', revised, 20).changed, 2);
    const on = { ...initialRule('packingPhotos'), mode: 'on' as const };
    assert.equal(
      affectedShops(panel, 'packingPhotos', on, 20, { proofKeys: false })
        .changed,
      0,
    );
    assert.equal(settings[key].rule.mode, 'on');
  } finally {
    f.dispose();
    context.db = null;
  }
});
void test('bulk pickup previews respect the role, selected shops and the exact change time', async () => {
  const f = makeDatabase();
  try {
    const { settings } = await controlPanel(f.db);
    const rule = initialRule('bulkBooking');
    const status = (at: number, role: 'Staff' | 'Super Admin', shop?: string) =>
      controlStatus(settings, 'bulkBooking', at, undefined, shop, role);
    settings.bulkBooking.planned = {
      at: 20,
      rule: { ...rule, mode: 'selected', shops: ['one'], superAdminOnly: true },
    };
    assert.equal(status(19, 'Staff', 'one').status, 'Allowed');
    assert.equal(status(20, 'Staff', 'one').status, 'Unavailable');
    assert.match(status(20, 'Staff').detail, /Only Super Admin/);
    assert.equal(status(20, 'Super Admin').status, 'Choose a shop');
    assert.equal(status(20, 'Super Admin', 'one').status, 'Allowed');
    assert.equal(status(20, 'Super Admin', 'two').status, 'Unavailable');
    assert.equal(
      controlStatus(settings, 'bulkBooking', 20, undefined, 'one').status,
      'Allowed',
    );
  } finally {
    f.dispose();
    context.db = null;
  }
});
void test('every switch has an accurate operator guide and new operational features start off with protected changes', () => {
  const guide = readFileSync(
    new URL('../lib/control-centre/README.md', import.meta.url),
    'utf8',
  );
  const rows = guide.split(/\r?\n/).filter((line) => /^\| \d+ \|/.test(line));
  assert.equal(rows.length, featureKeys.length);
  for (const key of featureKeys) {
    const f = features[key];
    const start = initialRule(key).mode === 'on' ? 'On' : '**Off**';
    assert.ok(
      rows.includes(
        ['', f.update, f.name, start, f.off, ''].join(' | ').trim(),
      ),
      key,
    );
  }
  for (const key of [
    'sellerConversion',
    'conversionPayments',
    'proofMaintenance',
    'orderAdjustments',
    'reviewRewards',
    'customProduction',
    'combinedShipping',
    'warehouseInventory',
  ] as const) {
    const rule = initialRule(key);
    assert.equal(rule.mode, 'off', key);
    assert.ok(needsConfirmation(key, { ...rule, mode: 'on' }, null), key);
    assert.ok(needsConfirmation(key, rule, Date.now() + 60000), key);
    assert.equal(needsConfirmation(key, rule, null), false, key);
  }
});
void test('setup uses the proposed offer dates, next Nepal day and the last station check', () => {
  const funding = {
    state: 'exhausted' as const,
    startsAt: 1,
    endsAt: 500,
    nextDayAt: 200,
    availableToday: 3,
    availableTotal: 200,
    dailyLimit: 100,
    totalLimit: 600,
  };
  const rule = {
    ...initialRule('reviewRewards'),
    reviewPoints: 5,
    reviewDailyPoints: 50,
    reviewTotalPoints: 120,
    reviewStartsAt: 15,
    reviewEndsAt: 450,
  };
  const check = (time: number, values: Partial<typeof rule> = {}) =>
    setupNote('reviewRewards', { funding, rewardLedger: true }, time, {
      ...rule,
      ...values,
    });
  assert.match(check(199)!, /left today/);
  assert.equal(check(200), null);
  assert.match(check(200, { reviewEndsAt: 501 })!, /start and end/);
  assert.match(check(200, { reviewDailyPoints: 101 })!, /limits/);
  assert.match(check(200, { reviewTotalPoints: 601 })!, /limits/);
  assert.match(check(450)!, /start and end/);
  assert.match(
    setupNote(
      'reviewRewards',
      { funding: { ...funding, state: 'paused' } },
      200,
      rule,
    )!,
    /Loyalty programme/,
  );
  assert.match(
    setupNote(
      'reviewRewards',
      { funding: { ...funding, availableTotal: 4 } },
      200,
      rule,
    )!,
    /one review/,
  );
  const station = {
    ready: true,
    checked: true,
    expires: 210,
    openBins: 1,
    weightsReady: true,
  };
  assert.equal(setupNote('warehouseInventory', { station }, 209), null);
  assert.match(
    setupNote('warehouseInventory', { station }, 210)!,
    /Print and scan/,
  );
});

void test('each new business setting needs a Control Centre destination or an explicit availability decision', () => {
  // The home page editor manages both slide sets. Rider settings are outside
  // the enabled marketplace, and service areas are parked in Business settings.
  const separate: Partial<Record<BusinessSettingKey, string>> = {
    homepage_hero_slides: '/admin/homepage',
    homepage_occasion_slides: '/admin/homepage',
    rider_remittance_business_days: 'inactive',
    rider_finance_policy: 'inactive',
    open_box_category_codes: 'inactive',
    open_box_service_area_codes: 'inactive',
  };
  const destinations = directory.flatMap((group) =>
    group.links.map(([, url]) => url),
  );
  for (const key of businessSettingKeys) {
    const path = separate[key] ?? '/admin/business-settings?setting=' + key;
    if (path !== 'inactive')
      assert.ok(destinations.includes(path), 'Missing editor for ' + key);
  }
});

void test('real route checks actor and role, saves once, detects stale choices and keeps history', async () => {
  const f = makeDatabase();
  try {
    const { POST } = await import('../app/api/admin/control-centre/route');
    const origin = 'http://localhost:3018';
    const request = (actor: string, source = origin) =>
      new Request(origin + '/api/admin/control-centre', {
        method: 'POST',
        headers: {
          origin: source,
          'content-type': 'application/json',
          'x-hastabazaar-actor': actor,
        },
        body: JSON.stringify(pause),
      });
    context.actor = 'operator';
    assert.equal((await POST(request('operator'))).status, 403);
    assert.equal((await POST(request('owner'))).status, 403);
    context.actor = 'owner';
    assert.equal(
      (await POST(request('owner', 'https://example.invalid'))).status,
      403,
    );
    const old = await readControl(f.db, 'orders');
    const response = await POST(request('owner'));
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await readControl(f.db, 'orders')).enabled, false);
    await assert.rejects(f.db.batch(old.guards()));
    assert.equal((await POST(request('owner'))).status, 409);
    const panel = await controlPanel(f.db);
    assert.equal(panel.history.length, 1);
    assert.deepEqual(
      { ...panel.volume },
      { openOrders: 1, reviews: 0, staff: 2 },
    );
    assert.deepEqual(
      panel.shops.map((shop) => shop.packing),
      [1, 0],
    );
    assert.deepEqual(panel.history[0].before, initialRule('orders'));
    const restore = {
      ...pause,
      rule: panel.history[0].before,
      revision: panel.settings.orders.revision,
    };
    await saveControl(f.db, 'owner', restore);
    assert.equal((await readControl(f.db, 'orders')).enabled, true);
    assert.equal((await controlPanel(f.db)).history.length, 2);
    f.sqlite.exec("DELETE FROM user_roles WHERE user_id='owner'");
    await assert.rejects(saveControl(f.db, 'owner', pause), /permission/);
  } finally {
    f.dispose();
    context.db = null;
  }
});
void test('Super Admin can schedule, replace and pause website performance with history and stale writes rejected',async()=>{
  const f=makeDatabase();
  try {
    const now=Date.now(),starts=now+300000;
    const current=initialRule('websitePerformance');
    const change={...pause,key:'websitePerformance',rule:{...current,speed:{...current.speed!,quality:73}},starts,reason:'Run a smaller image test'};
    await saveControl(f.db,'owner',change,now);
    const scheduled=await readControl(f.db,'websitePerformance',undefined,starts-1);
    assert.equal(scheduled.setting.rule.speed?.quality,80);
    assert.equal((await readControl(f.db,'websitePerformance',undefined,starts)).setting.rule.speed?.quality,73);
    await assert.rejects(saveControl(f.db,'owner',change,now));
    await saveControl(f.db,'owner',{...change,rule:{...current,mode:'paused'},starts:null,revision:scheduled.setting.revision,currentStart:starts},now);
    assert.equal((await readControl(f.db,'websitePerformance',undefined,starts+1)).enabled,false);
    const panel=await controlPanel(f.db,starts+1);
    assert.equal(panel.speedReport,undefined);
    assert.equal(panel.history.find(item=>item.starts===starts)?.cancelled,true);
  }finally{f.dispose();context.db=null;}
});

void test('Seller menu choices follow the shop, the scheduled start and the latest Super Admin edit', async () => {
  const f = makeDatabase();
  try {
    const key = 'sellerAccountMenu';
    const current = initialRule(key);
    assert.ok(current.sellerMenu?.includes('documents'));
    for (const sellerMenu of [['documents', 'documents'], ['bogus'], [123], ['__proto__'], 'bank', null]) {
      assert.throws(() => parseRule(key, { ...current, sellerMenu }), RangeError);
    }
    assert.throws(() => parseRule('orders', { ...initialRule('orders'), sellerMenu: ['bank'] }), RangeError);
    const now = Date.now(), starts = now + 300000;
    const change = { ...pause, key, starts, rule: { ...current, mode: 'selected', shops: ['one'], sellerMenu: ['bank'] },
      reason: 'Check the bank link in one shop.' };
    await assert.rejects(saveControl(f.db, 'operator', change, now), /permission/);
    await saveControl(f.db, 'owner', change, now);
    const before = await readControl(f.db, key, 'two', starts - 1);
    assert.equal(before.enabled, true);
    assert.equal((await readControl(f.db, key, 'two', starts)).enabled, false);
    assert.equal((await readControl(f.db, key, null, starts)).enabled, false);
    const included = await readControl(f.db, key, 'one', starts);
    assert.equal(included.enabled, true);
    assert.deepEqual(included.setting.rule.sellerMenu, ['bank']);
    await assert.rejects(saveControl(f.db, 'owner', change, now));
    await saveControl(f.db, 'owner', { ...change, starts:null, currentStart:starts,
      revision:before.setting.revision, rule:{...current, sellerMenu:[]} }, now);
    const after = await readControl(f.db, key, 'two', starts + 1);
    assert.equal(after.enabled, true);
    assert.deepEqual(after.setting.rule.sellerMenu, []);
    assert.equal((await controlPanel(f.db, starts+1)).history.find(entry => entry.starts === starts)?.cancelled, true);
  } finally {
    f.dispose();
    context.db = null;
  }
});

void test('only Super Admin can schedule the global Account dropdown and replace an older decision', async () => {
  const f = makeDatabase();
  try {
    const key = 'accountDropdown';
    const now = Date.now(), starts = now + 300000;
    const change = { ...pause, key, starts, reason: 'Use the direct dashboard link.' };
    assert.equal(features[key].shops, false);
    assert.equal((await readControl(f.db, key)).enabled, true);
    await assert.rejects(saveControl(f.db, 'operator', change, now), /permission/);
    await saveControl(f.db, 'owner', change, now);
    const scheduled = await readControl(f.db, key, null, starts - 1);
    assert.equal(scheduled.enabled, true);
    assert.equal((await readControl(f.db, key, null, starts)).enabled, false);
    await assert.rejects(saveControl(f.db, 'owner', change, now));
    await saveControl(f.db, 'owner', {
      ...change, rule: initialRule(key), starts: null, currentStart: starts,
      revision: scheduled.setting.revision, reason: 'Keep the menu available.',
    }, now);
    assert.equal((await readControl(f.db, key, null, starts + 1)).enabled, true);
    const panel = await controlPanel(f.db, starts + 1);
    assert.equal(panel.history.find(item => item.starts === starts)?.cancelled, true);
  } finally {
    f.dispose();
    context.db = null;
  }
});

void test('limited access, changed checklist, effective times and cancellation of an older schedule', async () => {
  const f = makeDatabase();
  try {
    const now = Date.now(),
      starts = now + 300000;
    const rule = {
      mode: 'selected',
      shops: ['one'],
      checks: ['Check clay pot', 'Wrap carefully'],
    };
    const change = { ...pause, key: 'packing', rule, starts };
    await saveControl(f.db, 'owner', change, now);
    assert.equal(
      (await readControl(f.db, 'packing', 'one', starts - 1)).enabled,
      false,
    );
    const open = await readControl(f.db, 'packing', 'one', starts);
    assert.equal(open.enabled, true);
    assert.equal(
      (await readControl(f.db, 'packing', 'two', starts)).enabled,
      false,
    );
    assert.ok(matchesPackingList(open.checklist, open.checklist));
    assert.equal(
      matchesPackingList(open.checklist, {
        ...open.checklist,
        checks: [rule.checks[0]],
      }),
      false,
    );
    await assert.rejects(
      f.db.batch(open.guards()),
      'database time has not reached the scheduled change',
    );
    const cancel = {
      ...change,
      rule: initialRule('packing'),
      starts: null,
      revision: open.setting.revision,
      currentStart: starts,
    };
    await saveControl(f.db, 'owner', cancel, now);
    const { history } = await controlPanel(f.db, starts + 1000);
    assert.equal(history.find((item) => item.starts === starts)?.cancelled, true);
    assert.deepEqual(history.find((item) => !item.starts)?.replaced, {
      at: starts,
      rule,
    });
    assert.equal(
      (await readControl(f.db, 'packing', 'one', starts + 1000)).enabled,
      false,
    );
    for (const invalid of [
      { ...rule, checks: [] },
      { ...rule, shops: ['missing'] },
      { ...rule, checks: ['x', 'x'] },
      { ...rule, mode: 'off' },
    ]) {
      await assert.rejects(
        saveControl(
          f.db,
          'owner',
          {
            ...change,
            revision: (await readControl(f.db, 'packing')).setting.revision,
            rule: invalid,
          },
          now,
        ),
        RangeError,
      );
    }
    assert.equal((await controlPanel(f.db)).history.length, 2);
  } finally {
    f.dispose();
  }
});
void test('history distinguishes two choices scheduled for the same time and keeps the latest one', async () => {
  const f = makeDatabase();
  try {
    const now = Date.now();
    const starts = now + 300000;
    const key = 'draftRemoval';
    const rule = { ...initialRule(key), recoveryDays: 45 };
    const first = { ...pause, key, starts, rule };
    await saveControl(f.db, 'owner', first, now);
    const { setting } = await readControl(f.db, key, 'one', now);
    const later = { ...rule, recoveryDays: 60 };
    await saveControl(
      f.db,
      'owner',
      { ...first, revision: setting.revision, currentStart: starts, rule: later },
      now,
    );
    const panel = await controlPanel(f.db, starts);
    assert.deepEqual(panel.settings[key].rule, later);
    assert.equal(panel.settings[key].planned, null);
    assert.equal(panel.history.length, 2);
    const original = panel.history.find((item) => item.cancelled);
    const latest = panel.history.find((item) => !item.cancelled);
    assert.deepEqual(original?.after, rule);
    assert.deepEqual(latest?.replaced, { at: starts, rule });
    assert.deepEqual(latest?.after, later);
  } finally {
    f.dispose();
  }
});
void test('concurrent changes have one winner, and failed audit writes roll back settings', async () => {
  const f = makeDatabase();
  try {
    const results = await Promise.allSettled([
      saveControl(f.db, 'owner', pause),
      saveControl(f.db, 'owner', pause),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    f.sqlite.exec(
      "CREATE TRIGGER fail_history BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'Test write failure'); END;",
    );
    await assert.rejects(
      saveControl(f.db, 'owner', { ...pause, key: 'prices' }),
    );
    assert.equal((await readControl(f.db, 'prices')).enabled, true);
    assert.equal((await controlPanel(f.db)).history.length, 1);
  } finally {
    f.dispose();
  }
});

void test('every control supports an audited pause and restore, with shop scope and exact scheduled boundaries', async () => {
  const f = makeDatabase();
  try {
    const now = Date.now(),
      starts = now + 300000;
    for (const key of featureKeys) {
      const original = initialRule(key);
      if (key === 'warehouseBilling') {
        await assert.rejects(
          saveControl(
            f.db,
            'owner',
            { ...pause, key, rule: { ...original, mode: 'on' } },
            now,
          ),
          /warehouse stock/i,
        );
        continue;
      }
      if (key === 'deliverySubsidy') {
        await assert.rejects(
          saveControl(
            f.db,
            'owner',
            { ...pause, key, rule: { ...original, mode: 'on' } },
            now,
          ),
          /enough money/,
        );
        await assert.rejects(
          saveControl(
            f.db,
            'owner',
            {
              ...pause,
              key,
              rule: { ...original, deliveryBudgetRs: 500, mode: 'on' },
            },
            now,
          ),
          /delivery discounts/,
        );
        continue;
      }
      const approve = async () => {
        const panel = await controlPanel(f.db, now);
        assert.equal(panel.secondReviewer, false);
        const request = panel.requests.find((r) => r.change.key === key);
        assert.ok(request, key);
        await saveControl(
          f.db,
          'owner',
          {
            key,
            id: request.id,
            decision: 'approve',
            reason: 'Checked the exact setting and time',
          },
          now + 1,
        );
      };
      for (const parent of prerequisites(key).reverse()) {
        const current = await readControl(f.db, parent, 'one', now);
        if (current.setting.rule.mode === 'on') continue;
        await saveControl(
          f.db,
          'owner',
          {
            ...pause,
            key: parent,
            rule: { ...initialRule(parent), mode: 'on' },
            revision: current.setting.revision,
          },
          now,
        );
      }
      const grant = features[key].shops
        ? { ...original, mode: 'selected', shops: ['one'] }
        : { ...original, mode: 'on' };
      if (key === 'warehouseInventory') {
        await assert.rejects(
          saveControl(f.db, 'owner', { ...pause, key, rule: grant }, now),
          /warehouse stock/i,
        );
        await assert.rejects(
          saveControl(
            f.db,
            'owner',
            { ...pause, key, rule: grant, starts },
            now,
          ),
          /start time/i,
        );
        assert.equal(
          (await readControl(f.db, key, 'one', starts)).enabled,
          false,
        );
        continue;
      }
      // Only a funded posting ledger can enable rewards. The full award flow
      // uses the separate loyalty fixture. This small DB must refuse it.
      if (key === 'reviewRewards') {
        await assert.rejects(
          saveControl(f.db, 'owner', { ...pause, key, rule: grant }, now),
          /points/i,
        );
        const funded = {
          ...grant,
          reviewPoints: 5,
          reviewDailyPoints: 50,
          reviewTotalPoints: 500,
          reviewStartsAt: now,
          reviewEndsAt: now + 86400000,
        };
        await assert.rejects(
          saveControl(
            f.db,
            'owner',
            { ...pause, key, rule: funded, starts },
            now,
          ),
          /ledger/i,
        );
        assert.equal(
          (await readControl(f.db, key, null, starts)).enabled,
          false,
        );
        assert.equal((await readControl(f.db, key)).setting.revision, null);
        continue;
      }
      const paused = { ...original, mode: 'paused' };
      await saveControl(f.db, 'owner', { ...pause, key, rule: paused }, now);
      const before = await readControl(f.db, key, 'one', now);
      assert.equal(before.enabled, false, key);
      await saveControl(
        f.db,
        'owner',
        {
          ...pause,
          key,
          rule: grant,
          starts,
          revision: before.setting.revision,
        },
        now,
      );
      if (
        [
          'returnExtensions',
          'ncmWeights',
          'packingPhotos',
          'assistedPacking',
        ].includes(key)
      ) {
        assert.equal(
          (await readControl(f.db, key, 'one', starts)).enabled,
          false,
          key,
        );
        await approve();
      }
      await assert.rejects(f.db.batch(before.guards()));
      assert.equal(
        (await readControl(f.db, key, 'one', starts - 1)).enabled,
        false,
        key,
      );
      const active = await readControl(f.db, key, 'one', starts);
      assert.equal(active.enabled, true, key);
      assert.equal(
        (await readControl(f.db, key, 'two', starts)).enabled,
        !features[key].shops,
        key,
      );
      await saveControl(
        f.db,
        'owner',
        {
          ...pause,
          key,
          rule: original,
          revision: active.setting.revision,
          currentStart: starts,
        },
        now,
      );
      if (key === 'ncmWeights') await approve();
      const restored = await readControl(f.db, key, 'one', starts + 1);
      assert.deepEqual(restored.setting.rule, original, key);
      assert.equal(restored.setting.planned, null, key);
    }
    const panel = await controlPanel(f.db);
    assert.equal(panel.history.length, Math.min(80, featureKeys.length * 3));
  } finally {
    f.dispose();
  }
});

void test('only custom and order changes accept bounded reply times, with old records defaulting to one day', async () => {
  const { parseRule } = await import('../lib/control-centre/features');
  for (const key of ['orderChanges', 'orderAdjustments', 'customProduction'] as const) {
    assert.equal(parseRule(key, pause.rule).responseHours, 24);
    for (const hours of [1, 12, 24])
      assert.equal(
        parseRule(key, { ...pause.rule, responseHours: hours }).responseHours,
        hours,
      );
    for (const hours of [0, 25, 1.5, NaN, '4', null])
      assert.throws(
        () => parseRule(key, { ...pause.rule, responseHours: hours }),
        /hours/,
      );
  }
  assert.throws(() => parseRule('orders', { ...pause.rule, responseHours: 4 }));
});

void test('gift guide rejects invalid labels, budget steps and dates, and keeps prior controls readable', async () => {
  const { parseRule, giftDefaults } =
    await import('../lib/control-centre/features');
  const base = initialRule('gifts');
  assert.deepEqual(parseRule('gifts', pause.rule).gift, giftDefaults);
  assert.throws(() => parseRule('orders', base));
  assert.equal(parseRule('draftRemoval', pause.rule).recoveryDays, 30);
  for (const recoveryDays of [0, -1, 1.1, 366, null, '30'])
    assert.throws(() =>
      parseRule('draftRemoval', { ...pause.rule, recoveryDays }),
    );
  assert.throws(() => parseRule('orders', { ...pause.rule, recoveryDays: 30 }));
  for (const invalid of [
    { title: ' ' },
    { nepali: '<' },
    { budgets: '300, 200' },
    { budgets: '1,1' },
    { budgets: '-7' },
    { budgets: '10,20,30,40,50,60' },
    { readyDays: 31 },
    { readyDays: 0.25 },
  ])
    assert.throws(
      () =>
        parseRule('gifts', { ...base, gift: { ...giftDefaults, ...invalid } }),
      RangeError,
    );
  const f = makeDatabase();
  try {
    const { readGiftGuide } = await import('../lib/control-centre/access');
    const gift = { ...giftDefaults, budgets: '800, 1500', readyDays: 0 };
    await saveControl(f.db, 'owner', {
      ...pause,
      key: 'gifts',
      rule: { ...base, gift },
    });
    assert.deepEqual(await readGiftGuide(f.db), gift);
    await saveControl(f.db, 'owner', {
      ...pause,
      key: 'gifts',
      revision: (await readControl(f.db, 'gifts')).setting.revision,
      rule: { ...pause.rule, gift },
    });
    assert.equal(await readGiftGuide(f.db), undefined);
  } finally {
    f.dispose();
  }
});

void test('global controls, pilot shops and scheduled pauses take precedence over narrower preferences', async () => {
  const { requires, prerequisites, enabledForShop, parseRule } =
    await import('../lib/control-centre/features');
  assert.deepEqual(prerequisites('parcelHandover'), [
    'parcelCodes',
    'packingSlips',
  ]);
  for (const n of [1, 21, 4.5, '6', null])
    assert.throws(() =>
      parseRule('bulkPacking', { ...pause.rule, batchLimit: n }),
    );
  assert.throws(() => parseRule('orders', { ...pause.rule, batchLimit: 8 }));
  for (const key of featureKeys)
    for (const parent of prerequisites(key)) {
      const f = makeDatabase();
      try {
        const now = Date.now(),
          starts = now + 60000;
        assert.ok(features[key].shops || !features[parent].shops);
        assert.ok(requires[key]);
        if (key === 'reviewRewards') {
          const rule = {
            mode: 'on',
            checks: [],
            shops: [],
            reviewPoints: 5,
            reviewDailyPoints: 50,
            reviewTotalPoints: 500,
            reviewStartsAt: now,
            reviewEndsAt: now + 86400000,
          };
          assert.deepEqual(parseRule(key, rule), rule);
          // Emulate a previously saved offer on a site whose posting ledger is
          // now missing. Pausing reviews must still close this dependency.
          f.sqlite
            .prepare(
              "INSERT INTO marketplace_settings(key,value,updated_at,updated_by) VALUES('control:reviewRewards',?,?,'owner')",
            )
            .run(
              JSON.stringify({ rule, revision: 'before', planned: null }),
              now,
            );
        }
        // These rules can already be active even if the station or funding
        // records are temporarily unavailable. Pausing must remain possible.
        for (const item of [key, ...prerequisites(key)]) {
          if (features[item].enabled || item === 'reviewRewards') continue;
          const rule = {
            ...initialRule(item),
            mode: 'on',
            ...(item === 'deliverySubsidy' ? { deliveryBudgetRs: 500 } : {}),
          };
          if (
            [
              'warehouseInventory',
              'warehouseBilling',
              'deliverySubsidy',
            ].includes(item)
          ) {
            f.sqlite
              .prepare(
                "INSERT INTO marketplace_settings(key,value,updated_at,updated_by) VALUES (?,?,?,'owner')",
              )
              .run(
                'control:' + item,
                JSON.stringify({ rule, revision: 'verified', planned: null }),
                now,
              );
          } else {
            await saveControl(
              f.db,
              'owner',
              { ...pause, key: item, rule },
              now,
            );
          }
        }
        const grant = await readControl(f.db, key, 'two', now);
        assert.equal(grant.enabled, true, key);
        const scoped =
          features[parent].shops && parent !== 'warehouseInventory';
        const rule = scoped
          ? { ...initialRule(parent), mode: 'selected', shops: ['one'] }
          : { ...initialRule(parent), ...pause.rule };
        const revision = (await readControl(f.db, parent)).setting.revision;
        await saveControl(
          f.db,
          'owner',
          { ...pause, key: parent, rule, starts, revision },
          now,
        );
        await assert.rejects(f.db.batch(grant.guards()));
        const panel = await controlPanel(f.db, now);
        for (const shop of ['one', 'two']) {
          assert.equal(
            (await readControl(f.db, key, shop, starts - 1)).enabled,
            true,
            key,
          );
          const allowed: boolean = shop === 'one' && scoped;
          assert.equal(
            (await readControl(f.db, key, shop, starts)).enabled,
            allowed,
            key,
          );
          assert.equal(
            enabledForShop(panel.settings, key, shop, starts),
            allowed,
            key,
          );
        }
      } finally {
        f.dispose();
      }
    }
});

void test('approval requests freeze the change, survive a refused decision and commit only once with two active owners', async () => {
  const f = makeDatabase();
  try {
    const now = Date.now();
    f.sqlite.exec("INSERT INTO user_roles VALUES('operator','super_admin')");
    const enable = {
      ...pause,
      key: 'upgradeReview',
      rule: { mode: 'selected', shops: ['one'], checks: [] },
      reason: 'Check new documents',
    };
    await assert.rejects(
      saveControl(f.db, 'owner', enable, now, [], false),
      /review steps/,
    );
    await saveControl(f.db, 'owner', enable, now);
    const getPanel = () => controlPanel(f.db, now + 1);
    assert.equal(
      (await readControl(f.db, 'upgradeReview', 'one')).enabled,
      false,
    );
    const pending = await getPanel();
    assert.equal(pending.secondReviewer, true);
    assert.equal(pending.history.length, 0);
    const request = pending.requests[0];
    const answer = {
      id: request.id,
      key: enable.key,
      decision: 'approve',
      reason: 'Checked pilot list',
    };
    await assert.rejects(
      saveControl(f.db, 'operator', { ...answer, decision: 'withdraw' }),
      /Only the sender/,
    );
    await assert.rejects(
      saveControl(f.db, 'owner', { ...answer, decision: 'decline' }),
      /Withdraw/,
    );
    await assert.rejects(
      saveControl(f.db, 'operator', { ...answer, rule: pause.rule }),
      /decision/,
    );
    await assert.rejects(saveControl(f.db, 'operator', enable), /open request/);
    await assert.rejects(
      saveControl(f.db, 'operator', answer, request.expires),
      /ended/,
    );
    f.sqlite.exec("UPDATE users SET status='inactive' WHERE id='owner'");
    await assert.rejects(saveControl(f.db, 'operator', answer), /permission/);
    f.sqlite.exec("UPDATE users SET status='active' WHERE id='owner'");
    const results = await Promise.allSettled([
      saveControl(f.db, 'operator', answer),
      saveControl(f.db, 'operator', answer),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const done = await getPanel();
    assert.equal(done.requests.length, 0);
    assert.equal(done.history.length, 1);
    assert.equal(done.history[0].actor, 'Operator');
    assert.equal(done.history[0].reason, answer.reason);
    assert.deepEqual(done.history[0].request, {
      actor: 'Owner', at: now, reason: enable.reason,
    });
    assert.equal(Object.hasOwn(done.settings.upgradeReview, 'request'), false);
    assert.equal(
      (await readControl(f.db, 'upgradeReview', 'one')).enabled,
      true,
    );
    assert.equal(
      (await readControl(f.db, 'upgradeReview', 'two')).enabled,
      false,
    );
    assert.deepEqual(
      f.sqlite
        .prepare('SELECT action FROM audit_logs ORDER BY rowid')
        .all()
        .map((row) => row.action),
      ['control.requested', 'control.approved', 'control.changed'],
    );
  } finally {
    f.dispose();
  }
});
void test('the sender can approve a protected change with another owner active, but setup and start time are checked again', async (t) => {
  const f = makeDatabase();
  t.after(() => f.dispose());
  f.sqlite.exec("INSERT INTO user_roles VALUES('operator','super_admin')");
  const now = Date.now();
  const key = 'proofMaintenance';
  const starts = now + 300000;
  const proposal = {
    ...pause,
    key,
    starts,
    rule: { ...initialRule(key), mode: 'on' },
    reason: 'Test protected copies',
  };
  await saveControl(f.db, 'owner', proposal, now, [], true, async () => null);
  const [pending] = (await controlPanel(f.db, now)).requests;
  const decision = {
    key,
    id: pending.id,
    decision: 'approve',
    reason: 'Checked recovery',
  };
  const decide = (at: number, issue: string | null = null) =>
    saveControl(f.db, 'owner', decision, at, [], undefined, async () => issue);
  await assert.rejects(decide(now + 1, 'Check storage'), /Check storage/);
  await assert.rejects(decide(starts), /ended/);
  assert.equal((await readControl(f.db, key, null, starts)).enabled, false);
  assert.equal((await controlPanel(f.db, now + 2)).requests[0].id, pending.id);
  await decide(now + 3);
  await assert.rejects(decide(now + 4), /ended/);
  assert.equal((await readControl(f.db, key, null, starts - 1)).enabled, false);
  assert.equal((await readControl(f.db, key, null, starts)).enabled, true);
  const saved = await controlPanel(f.db, now + 4);
  assert.equal(saved.requests.length, 0);
  assert.equal(saved.history.length, 1);
  assert.deepEqual(saved.history[0].request, {
    actor: 'Owner',
    at: now,
    reason: proposal.reason,
  });
  assert.equal(saved.history[0].actor, 'Owner');
  assert.equal(saved.history[0].reason, decision.reason);
  assert.deepEqual(
    f.sqlite
      .prepare('SELECT action,actor_id FROM audit_logs ORDER BY rowid')
      .all()
      .map((r) => [r.action, r.actor_id]),
    [
      ['control.requested', 'owner'],
      ['control.approved', 'owner'],
      ['control.changed', 'owner'],
    ],
  );
});
void test('decline, withdraw, expiry, and a later urgent pause all keep an old request from reopening orders', async () => {
  const f = makeDatabase();
  try {
    const now = Date.now();
    f.sqlite.exec("INSERT INTO user_roles VALUES('operator','super_admin')");
    await saveControl(f.db, 'owner', {
      ...pause,
      rule: { ...pause.rule, mode: 'off' },
    });
    const revision = (await readControl(f.db, 'orders')).setting.revision;
    const open = {
      ...pause,
      rule: initialRule('orders'),
      revision,
      starts: now + 120000,
    };
    for (const decision of ['decline', 'withdraw', 'pause']) {
      await saveControl(f.db, 'owner', open, now);
      const id = (await controlPanel(f.db, now)).requests[0].id;
      const answer = {
        id,
        key: 'orders',
        decision,
        reason: 'Check prices first',
      };
      await assert.rejects(
        saveControl(
          f.db,
          'operator',
          { ...answer, decision: 'approve' },
          open.starts,
        ),
        /ended/,
      );
      if (decision === 'pause')
        await saveControl(f.db, 'owner', { ...pause, revision }, now + 1);
      else
        await saveControl(
          f.db,
          decision === 'withdraw' ? 'owner' : 'operator',
          answer,
          now + 1,
        );
      await assert.rejects(
        saveControl(
          f.db,
          'operator',
          { ...answer, decision: 'approve' },
          now + 2,
        ),
        /ended/,
      );
      assert.equal((await controlPanel(f.db)).requests.length, 0);
      assert.equal(
        (await readControl(f.db, 'orders', null, open.starts)).enabled,
        false,
      );
    }
  } finally {
    f.dispose();
  }
});
void test('the protected editor needs current identity and password and never writes the password into history', async () => {
  const f = makeDatabase();
  try {
    const { POST } = await import('../app/api/admin/control-centre/route');
    const { hostedSessionHash, passwordRecord } =
      await import('../lib/auth/hosted-session');
    const origin = 'http://localhost:3018',
      cookie = 'hastabazaar_session=' + crypto.randomUUID();
    const now = Date.now(),
      proof = crypto.randomUUID(),
      credential = await passwordRecord(proof);
    f.sqlite
      .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
      .run('owner', credential.hash, credential.salt, now, now);
    f.sqlite
      .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
      .run(
        hostedSessionHash(new Headers({ cookie })),
        'owner',
        now + 600000,
        now,
        now,
      );
    const request = (password?: string, change: Record<string, unknown> = {}) =>
      POST(
        new Request(origin + '/api/admin/control-centre', {
          method: 'POST',
          headers: {
            cookie,
            origin,
            'content-type': 'application/json',
            'x-hastabazaar-actor': 'owner',
          },
          body: JSON.stringify({
            ...pause,
            key: 'twoStepSetup',
            password,
            expectsReview: false,
            ...change,
          }),
        }),
      );
    assert.equal((await request()).status, 403);
    assert.equal((await request('Wrong example')).status, 422);
    assert.equal((await readControl(f.db, 'twoStepSetup')).enabled, true);
    const response = await request(proof);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await readControl(f.db, 'twoStepSetup')).enabled, false);
    for (const key of [
      'proofMaintenance',
      'sellerConversion',
      'conversionPayments',
    ] as const) {
      const blocked = await request(proof, {
        key,
        rule: { ...initialRule(key), mode: 'on' },
      });
      assert.equal(blocked.status, 409, await blocked.clone().text());
      assert.equal((await readControl(f.db, key)).setting.revision, null);
    }
    for (const table of ['audit_logs', 'marketplace_settings'])
      assert.ok(
        !JSON.stringify(
          f.sqlite.prepare('SELECT * FROM ' + table).all(),
        ).includes(proof),
      );
  } finally {
    f.dispose();
  }
});
