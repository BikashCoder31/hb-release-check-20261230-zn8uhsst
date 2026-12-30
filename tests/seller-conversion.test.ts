import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conversionFixture,
  conversionListings,
} from './helpers/conversion-fixture';
import {
  applyDueConversions,
  changeConversion,
  conversionPanel,
} from '../lib/managed-commerce/conversion';
import {
  readUpgradeFees,
  saveConversionFees,
} from '../lib/managed-commerce/upgrade-fees';
import { resolveRuntimeEnvironment } from '../lib/staging/environment';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { getCommissionCheckoutAcceptance } from '../lib/db/repositories/commission-rates';
import { getCommissionSetting } from '../lib/db/repositories/marketplace-settings';

void test('verified owner accepts current terms, independent approval activates without changing identity or beneficiary', async () => {
  const f = await conversionFixture();
  try {
    const { db, sqlite, ctx, enable, act, read, prepare } = f;
    assert.equal(await conversionPanel(db, ctx()), null);
    await enable();
    const prior = () =>
      [
        'seller_beneficiary_versions',
        'seller_protected_revisions',
        'seller_documents',
        'seller_registration_intakes',
        'managed_maker_application_details',
        'order_items',
        'managed_commercial_snapshots',
      ].map((t) => sqlite.prepare('SELECT * FROM ' + t).all());
    const before = prior();
    const simulation = resolveRuntimeEnvironment({
      runtimeEnvironment: 'test',
    });
    assert.equal(
      await conversionPanel(db, { ...ctx(), environment: simulation }),
      null,
    );
    assert.deepEqual((await read()).issues, []);
    await assert.rejects(act('submit', 'owner', { accepted: false }), /owner/);
    const request = await prepare('submit');
    await changeConversion(db, ctx(), request);
    await changeConversion(db, ctx(), request);
    await assert.rejects(act('submit'), /changed/);
    const decision = await prepare('approve', 'super_admin');
    await assert.rejects(
      changeConversion(db, { ...ctx(), role: 'super_admin' }, decision),
      /does not own/,
    );
    await assert.rejects(changeConversion(db, ctx(), decision), /does not own/);
    await changeConversion(db, ctx('super_admin'), decision);
    await changeConversion(db, ctx('super_admin'), decision);
    assert.equal((await read()).status, 'applied');
    assert.equal(
      sqlite
        .prepare(
          'SELECT participation_route FROM seller_participation_profiles',
        )
        .get()?.participation_route,
      'registered_seller',
    );
    assert.equal(
      sqlite
        .prepare(
          'SELECT simulation_label FROM seller_agreement_acceptance_history',
        )
        .get()?.simulation_label,
      null,
    );
    assert.equal(
      sqlite
        .prepare('SELECT accepted_by FROM seller_agreement_acceptance_history')
        .get()?.accepted_by,
      f.actorId,
    );
    assert.ok(
      await getCommissionCheckoutAcceptance(
        db,
        f.sellerId,
        await getCommissionSetting(db),
        Date.now(),
      ),
    );
    assert.deepEqual(prior(), before);
  } finally {
    f.sqlite.close();
  }
});
void test('revocable private note, frozen fees, correction, no collection and cancellation after fee hold', async () => {
  const f = await conversionFixture();
  try {
    const { db, sqlite, environment, ctx, enable, act, read, prepare } = f;
    await enable();
    async function fees(self: number, assisted: number, waive = false) {
      const { policy } = await readUpgradeFees(db, Date.now(), true);
      await saveConversionFees(db, 'reviewer', environment, {
        fees: { self, assisted, waivedShops: waive ? [f.sellerId] : [] },
        revision: policy.revision,
        currentStart: null,
        starts: null,
        reason: 'Fictional upgrade fees in memory.',
      });
    }
    await fees(1200, 2500);
    assert.equal((await readUpgradeFees(db, Date.now())).policy.fees.self, 0);
    await act('grant', 'owner', { helperId: 'helper' });
    const help = await read('admin');
    assert.equal(help.agreement, null);
    assert.equal(help.legalName, undefined);
    const suggest = await prepare('note', 'admin', {
      note: 'Look at your business PAN before submitting.',
    });
    await act('revoke');
    await assert.rejects(
      changeConversion(db, ctx('admin'), suggest),
      /chosen helper/,
    );
    await act('grant', 'owner', { helperId: 'helper' });
    await act('note', 'admin', {
      note: 'Review your bank details and PAN first.',
    });
    assert.equal((await read()).quote.due, 2500);
    await act('submit');
    assert.equal(await conversionPanel(db, ctx('admin')), null);
    await fees(1200, 2500, true);
    await act('correct', 'super_admin', {
      note: 'Please review your agreement once more.',
    });
    await enable(false);
    await act('submit');
    await assert.rejects(act('approve', 'super_admin'), /paused/);
    await enable();
    await act('approve', 'super_admin');
    assert.equal((await read()).status, 'fee_hold');
    assert.equal((await read()).quote.due, 2500);
    await assert.rejects(act('apply', 'super_admin'));
    assert.equal(
      sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get()?.n,
      0,
    );
    assert.equal(
      sqlite
        .prepare(
          'SELECT participation_route FROM seller_participation_profiles',
        )
        .get()?.participation_route,
      'managed_maker',
    );
    await act('cancel');
    assert.equal((await read()).quote.waived, true);
    await act('submit');
    await act('approve', 'super_admin');
    assert.equal((await read()).status, 'applied');
  } finally {
    f.sqlite.close();
  }
});
function prepareOffer(f: Awaited<ReturnType<typeof conversionFixture>>) {
  conversionListings(f, 1);
  const { sqlite } = f;
  sqlite.exec(`INSERT INTO product_offer_versions(id,product_id,matrix_json,created_by,created_at)
    VALUES('cup-v1','cup-001','{}','maker-user',1);
    INSERT INTO product_offer_identities(id,product_id,platform_sku,physical_json,stock_family_key,base_unit,units_per_offer,created_at)
    VALUES('blue-cup','cup-001','BLUE-CUP','{}','blue','piece',1,1);
    INSERT INTO product_offer_heads(product_id,revision,current_version_id,inventory_mapped,updated_at)
    VALUES('cup-001',1,'cup-v1',1,1);
    INSERT INTO product_offer_current(offer_id,product_id,version_id,offer_json)
    VALUES('blue-cup','cup-001','cup-v1','{"browseOnly":false,"price":"120"}');
    INSERT INTO offer_stock(offer_id,available,reserved,revision,confirmed_at,updated_at)
    VALUES('blue-cup',7,0,1,1,1)`);
  return () => {
    sqlite.exec(`INSERT INTO carts(id,user_id,created_at,updated_at)
      VALUES('offer-cart','helper',1,1);
      INSERT INTO cart_offer_lines(id,cart_id,product_id,offer_id,version_id,quantity,revision,snapshot_json,created_at,updated_at)
      VALUES('chosen-cup','offer-cart','cup-001','blue-cup','cup-v1',2,0,'{}',1,1)`);
  };
}

void test('late offer cart blocks registration at commit and stays intact after expiry', async () => {
  const f = await conversionFixture();
  try {
    const { sqlite, enable, act, read } = f;
    const addCart = prepareOffer(f);
    await enable();
    await act('submit');
    f.setBeforeBatch(addCart);
    await assert.rejects(act('approve', 'super_admin'), /changed/);
    assert.equal((await read()).status, 'submit');
    assert.match((await read()).issues.join(' '), /carts/);
    sqlite.exec("UPDATE carts SET expires_at=2 WHERE id='offer-cart'");
    await act('approve', 'super_admin');
    assert.equal((await read()).status, 'applied');
    assert.equal(
      sqlite
        .prepare("SELECT quantity FROM cart_offer_lines WHERE id='chosen-cup'")
        .get()?.quantity,
      2,
    );
  } finally {
    f.sqlite.close();
  }
});

void test('a new offer stock count invalidates a registration review without overwriting stock', async () => {
  const f = await conversionFixture();
  try {
    const { sqlite, enable, act, read } = f;
    prepareOffer(f);
    await enable();
    await act('submit');
    assert.equal((await read('super_admin')).listings[0].stock, 7);
    f.setBeforeBatch(() => {
      sqlite.exec(
        "UPDATE offer_stock SET available=4, revision=revision+1 WHERE offer_id='blue-cup'",
      );
    });
    await assert.rejects(act('approve', 'super_admin'), /changed/);
    assert.equal((await read()).status, 'submit');
    assert.equal((await read('super_admin')).listings[0].stock, 4);
    await assert.rejects(act('approve', 'super_admin'), /changed/);
  } finally {
    f.sqlite.close();
  }
});

void test('scheduled activation honors pause, clock, lost eligibility and safe retries', async () => {
  const f = await conversionFixture();
  try {
    const { db, sqlite, enable, act, environment, read } = f;
    const addCart = prepareOffer(f);
    await enable();
    await act('submit');
    const effective = Date.now() + 400;
    await act('approve', 'super_admin', { effective });
    const run = (now = Date.now()) =>
      applyDueConversions(db, environment, now, Date.now() + 10000);
    assert.equal(await run(effective - 1), 0);
    await enable(false);
    await new Promise((resolve) => setTimeout(resolve, 420));
    assert.equal(await run(), 0);
    await enable();
    sqlite.exec("UPDATE users SET status='disabled' WHERE id='reviewer'");
    assert.equal(await run(), 0);
    sqlite.exec("UPDATE users SET status='active' WHERE id='reviewer'");
    addCart();
    assert.equal(await run(), 0);
    assert.equal((await read()).status, 'schedule');
    sqlite.exec("UPDATE carts SET expires_at=2 WHERE id='offer-cart'");
    assert.equal(await run(), 1);
    assert.equal(await run(), 0);
    assert.equal((await read()).status, 'applied');
  } finally {
    f.sqlite.close();
  }
});
void test('a late change to evidence or a control rolls back every activation write', async () => {
  const f = await conversionFixture();
  try {
    const { sqlite, enable, act, read } = f;
    await enable();
    await act('submit');
    f.setBeforeBatch(() => enable(false));
    await assert.rejects(act('approve', 'super_admin'), /changed/);
    await enable();
    f.setBeforeBatch(() => {
      sqlite.exec(
        "UPDATE seller_documents SET valid_until=1 WHERE kind='pan_certificate'",
      );
    });
    await assert.rejects(act('approve', 'super_admin'), /changed/);
    assert.match((await read()).issues.join(' '), /business PAN/);
    assert.equal(
      sqlite
        .prepare(
          'SELECT participation_route FROM seller_participation_profiles',
        )
        .get()?.participation_route,
      'managed_maker',
    );
    assert.equal(
      sqlite
        .prepare(
          'SELECT COUNT(*) AS n FROM seller_agreement_acceptance_history',
        )
        .get()?.n,
      0,
    );
  } finally {
    f.sqlite.close();
  }
});

void test('a listing needs explicit review and a late cart keeps its contents and blocks conversion', async () => {
  const f = await conversionFixture();
  try {
    const { sqlite, enable, act, read } = f;
    sqlite.exec(`INSERT INTO categories(id,slug,name_en,is_active,sort_order,created_at,updated_at) VALUES('craft','craft','Craft',1,1,1,1);
 INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,inventory_quantity,producer,country_of_origin,materials,status,created_at,updated_at)
 VALUES('cup','maker','craft','fictional-cup','TEST-CUP','Fictional cup','Fictional product to review',12000,10,'Fictional Maker','NP','Fictional clay','published',1,1);`);
    await enable();
    await act('submit');
    await assert.rejects(
      act('approve', 'super_admin', { products: [] }),
      /listing/,
    );
    f.setBeforeBatch(() =>
      sqlite.exec(`INSERT INTO carts(id,user_id,created_at,updated_at) VALUES('fixture-cart','helper',1,1);
 INSERT INTO cart_items(id,cart_id,product_id,quantity,created_at,updated_at) VALUES('fixture-line','fixture-cart','cup',2,1,1);`),
    );
    await assert.rejects(act('approve', 'super_admin'), /changed/);
    assert.match((await read()).issues.join(' '), /carts/);
    assert.equal(
      sqlite
        .prepare("SELECT quantity FROM cart_items WHERE id='fixture-line'")
        .get()?.quantity,
      2,
    );
    assert.equal(
      sqlite
        .prepare("SELECT inventory_quantity FROM products WHERE id='cup'")
        .get()?.inventory_quantity,
      10,
    );
    assert.equal((await read()).status, 'submit');
  } finally {
    f.sqlite.close();
  }
});

void test('review of 200 listings rejects missing pages, duplicates and stale prices before converting the full shop', async () => {
  const f = await conversionFixture();
  try {
    const { db, sqlite, enable, act, read, prepare, ctx } = f;
    await enable();
    conversionListings(f, 200);
    await act('submit');
    const products = (await read('super_admin')).listings.map((p) => p.id);
    assert.equal(products.length, 200);
    await assert.rejects(
      act('approve', 'super_admin', {
        products: products.filter((_, i) => i < 110 || i >= 120),
      }),
      /listing/,
    );
    await assert.rejects(
      act('approve', 'super_admin', {
        products: [...products.slice(0, -1), products[0]],
      }),
      /listing/,
    );
    const stale = await prepare('approve', 'super_admin');
    f.setBeforeBatch(() =>
      sqlite.exec("UPDATE products SET price_paisa=13000 WHERE id='cup-198'"),
    );
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), stale),
      /changed/,
    );
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), stale),
      /changed/,
    );
    await act('correct', 'super_admin', {
      note: 'Review the revised product price.',
    });
    await act('submit');
    await act('approve', 'super_admin');
    assert.equal((await read()).status, 'applied');
    assert.equal(
      sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM products WHERE status='published' AND inventory_quantity=10",
        )
        .get()?.n,
      200,
    );
  } finally {
    f.sqlite.close();
  }
});
void test('a shop over the bounded review limit cannot submit a partial application', async () => {
  const f = await conversionFixture();
  try {
    await f.enable();
    conversionListings(f, 201);
    await assert.rejects(f.act('submit'), /200 approved/);
    assert.equal((await f.read()).status, null);
  } finally {
    f.sqlite.close();
  }
});

import {
  conversionQueue,
  registrationEntry,
} from '../lib/managed-commerce/conversion-queue';
import { upgradeFeePanel } from '../lib/managed-commerce/upgrade-fees';

void test('Only the invited helper and eligible reviewers get work. Pausing keeps recovery available and cancellation supersedes the due job', async () => {
  const f = await conversionFixture();
  try {
    const { ctx, db, enable, act, read, sellerId, environment, sqlite } = f;
    const queue = async (role: 'admin' | 'super_admin') =>
      (await conversionQueue(db, { ...ctx(role), role, page: 1 })).requests;
    const entry = () => registrationEntry(db, { ...ctx(), native: true });
    assert.equal(await entry(), null);
    await enable();
    assert.match((await entry())!, /Become/);
    assert.deepEqual(await queue('admin'), []);
    await act('grant', 'owner', { helperId: 'helper' });
    const [invite] = await queue('admin');
    assert.equal(invite.sellerId, sellerId);
    assert.deepEqual(Object.keys(invite).sort(), [
      'at',
      'name',
      'sellerId',
      'step',
    ]);
    assert.deepEqual(await queue('super_admin'), []);
    const suggestion = await f.prepare('note', 'admin', {
      note: 'Please check your registration.',
    });
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), suggestion),
      /chosen helper/,
    );
    await assert.rejects(
      changeConversion(db, ctx('admin'), { ...suggestion, action: 'approve' }),
      /chosen helper/,
    );
    await act('revoke');
    assert.deepEqual(await queue('admin'), []);
    await act('grant', 'owner', { helperId: 'helper' });
    await act('note', 'admin', {
      note: 'Please check the business certificate.',
    });
    await act('submit');
    assert.deepEqual(await queue('admin'), []);
    assert.equal((await queue('super_admin'))[0].step, 'submit');
    const effective = Date.now() + 600000;
    await act('approve', 'super_admin', { effective });
    assert.equal((await read('super_admin')).scheduleDue, false);
    assert.equal((await read('super_admin')).scheduledReviewer, true);
    await assert.rejects(act('apply', 'super_admin'), /scheduled/);
    assert.equal((await queue('super_admin'))[0].step, 'schedule');
    await enable(false);
    assert.match((await entry())!, /history/);
    assert.equal((await queue('super_admin'))[0].step, 'schedule');
    await act('cancel');
    assert.deepEqual(await queue('super_admin'), []);
    await enable();
    assert.equal(
      await applyDueConversions(
        db,
        environment,
        effective + 1,
        Date.now() + 6000,
      ),
      0,
    );
    assert.equal((await read()).status, 'cancel');
    sqlite.exec("UPDATE users SET status='disabled' WHERE id='reviewer'");
    await assert.rejects(queue('super_admin'), /permission/);
  } finally {
    f.sqlite.close();
  }
});

void test('a shop can finish registration or remove help while invitations and staff notes are paused', async () => {
  const f = await conversionFixture();
  try {
    const { db, ctx, act, prepare, read, enable, sellerId } = f;
    const key = 'conversionAssistance';
    const set = async (
      mode: 'paused' | 'selected',
      starts: number | null = null,
    ) => {
      const { setting } = await readControl(db, key, sellerId);
      await saveControl(db, 'reviewer', {
        key,
        revision: setting.revision,
        currentStart: setting.planned?.at ?? null,
        starts,
        reason: 'Review invitations for this maker.',
        rule: {
          mode,
          shops: mode === 'selected' ? [sellerId] : [],
          checks: [],
        },
      });
    };
    const queue = async (now = Date.now()) =>
      (
        await conversionQueue(db, {
          ...ctx('admin'),
          role: 'admin',
          page: 1,
          now,
        })
      ).requests;
    await enable();
    await act('grant', 'owner', { helperId: 'reviewer' });
    const check = await prepare('note', 'super_admin', {
      note: 'Review the sample business name.',
    });
    await set('paused');
    assert.deepEqual(
      (
        await conversionQueue(db, {
          ...ctx('super_admin'),
          role: 'super_admin',
          page: 1,
        })
      ).requests,
      [],
    );
    assert.equal(await conversionPanel(db, ctx('super_admin')), null);
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), check),
      /help is paused/,
    );
    await act('revoke');
    await set('selected');
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), check),
      /chosen helper/,
    );
    const invite = await prepare('grant', 'owner', { helperId: 'helper' });
    f.setBeforeBatch(() => set('paused'));
    await assert.rejects(changeConversion(db, ctx(), invite), /changed/);
    assert.deepEqual((await read()).helpers, []);
    await assert.rejects(changeConversion(db, ctx(), invite), /help is paused/);
    await set('selected');
    await changeConversion(db, ctx(), invite);
    assert.equal((await queue()).length, 1);
    const note = await prepare('note', 'admin', {
      note: 'Check your new registration.',
    });
    const starts = Date.now() + 300000;
    await set('paused', starts);
    assert.equal((await queue(starts - 1)).length, 1);
    assert.deepEqual(await queue(starts), []);
    const future = { ...ctx('admin'), now: starts };
    assert.equal(await conversionPanel(db, future), null);
    await assert.rejects(changeConversion(db, future, note), /help is paused/);
    f.setBeforeBatch(() => set('paused'));
    await assert.rejects(changeConversion(db, ctx('admin'), note), /changed/);
    assert.deepEqual(await queue(), []);
    await act('revoke');
    await set('selected');
    await act('grant', 'owner', { helperId: 'helper' });
    await enable(false);
    assert.deepEqual(await queue(), []);
    assert.equal(await conversionPanel(db, ctx('admin')), null);
    await enable();
    const accepted = await prepare('note', 'admin', {
      note: 'Check your business proof.',
    });
    await changeConversion(db, ctx('admin'), accepted);
    await set('paused');
    await changeConversion(db, ctx('admin'), accepted);
    assert.equal((await read()).note, 'Check your business proof.');
    assert.equal((await read()).quote.path, 'assisted');
    await act('revoke');
    assert.equal((await read()).quote.path, 'self');
    await act('submit');
    await act('approve', 'super_admin');
    assert.equal((await read()).status, 'applied');
  } finally {
    f.sqlite.close();
  }
});

void test('Fee retries preserve the latest policy, cancelled schedule and single history row per decision', async () => {
  const f = await conversionFixture();
  try {
    const { db, environment, enable, read } = f;
    await enable();
    const save = (body: Record<string, unknown>) =>
      saveConversionFees(db, 'reviewer', environment, body);
    const request = {
      requestId: crypto.randomUUID(),
      currentStart: null,
      revision: null,
      reason: 'Review separate future fees.',
      starts: Date.now() + 7200000,
      fees: { self: 1000, assisted: 2200, waivedShops: [] },
    };
    await save(request);
    await save(request);
    const first = await upgradeFeePanel(db, Date.now(), true);
    assert.equal(first.history.length, 1);
    assert.equal((await read()).quote.due, 0);
    await assert.rejects(
      save({ ...request, reason: 'Changed request.' }),
      /changed/,
    );
    const replacement = {
      ...request,
      requestId: crypto.randomUUID(),
      currentStart: request.starts,
      revision: first.policy.revision,
      starts: null,
      fees: { ...request.fees, self: 4300 },
    };
    await save(replacement);
    await save(request);
    assert.equal((await read()).quote.due, 4300);
    const after = await upgradeFeePanel(db, request.starts + 1, true);
    assert.equal(after.history.length, 2);
    assert.equal(after.policy.fees.self, 4300);
    assert.equal(after.policy.planned, null);
    await assert.rejects(
      save({ ...request, requestId: crypto.randomUUID() }),
      /changed/,
    );
  } finally {
    f.sqlite.close();
  }
});
