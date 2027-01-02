import assert from 'node:assert/strict';
import test from 'node:test';
import { filteredSuggestions } from '../lib/catalog/filtered-suggestions';
import {
  parseRecipientIdeas,
  recipientDefaults,
} from '../lib/catalog/recipient-ideas';
import { readControl, readShopDisplay } from '../lib/control-centre/access';
import { initialRule, parseRule } from '../lib/control-centre/features';
import {
  ControlConflict,
  controlPanel,
  saveControl,
} from '../lib/control-centre/management';
import { quickFilterOrder } from '../lib/catalog/display-options';
import { resolveShopSearch } from '../lib/catalog/shop-search';
import { otherShopProducts } from '../lib/catalog/related-listings';
import { PublicCatalogueRequest } from '../lib/products/public-catalogue-query';
import {
  countPublishedProducts,
  listDiscoveryCounts,
  listPublishedProducts,
  readPublishedPage,
} from '../lib/db/repositories/products';
import {
  getProductWorkspace,
  saveProductWorkspace,
  submitProductIntake,
} from '../lib/products/intake-workspace';
import {
  getProductPublicationReview,
  reviewProductPublication,
  rebaseProductWorkspace,
  submitProductPriceRevision,
} from '../lib/products/publication';
import { checkedDiscoveryFixture } from './helpers/checked-discovery-fixture';
import { publishedOfferFixture } from './helpers/public-offer-fixture';

const pause = (key: string, starts: number | null = null) => ({
  key,
  revision: null,
  currentStart: null,
  starts,
  rule: { mode: 'paused', shops: [], checks: [] },
  reason: 'Test the pause in an isolated shop.',
});

void test('filter names and order preserve existing records and reject extra fields, missing groups and unsafe text', () => {
  const base = { mode: 'on', shops: [], checks: [] };
  const defaults = initialRule('discoveryFilters');
  assert.deepEqual(parseRule('discoveryFilters', base), defaults);
  const { labels } = defaults.filterDisplay!;
  for (const order of [
    [],
    [...quickFilterOrder, 'q'],
    [...quickFilterOrder.slice(1), 'price'],
  ])
    assert.throws(
      () =>
        parseRule('discoveryFilters', {
          ...base,
          filterDisplay: { labels, order },
        }),
      RangeError,
    );
  for (const ready of [
    { en: '', ne: '' },
    { en: 'x'.repeat(49), ne: '' },
    { en: 'Size', ne: '' },
    { en: 'Soon', ne: '<b>अब</b>' },
    { en: 'Soon', ne: '', checked: true },
  ]) {
    assert.throws(
      () =>
        parseRule('discoveryFilters', {
          ...base,
          filterDisplay: { order: null, labels: { ...labels, ready } },
        }),
      RangeError,
    );
  }
  assert.throws(
    () =>
      parseRule('discoveryFilters', {
        ...base,
        filterDisplay: {
          order: null,
          labels: { ...labels, unknown: labels.price },
        },
      }),
    RangeError,
  );
  assert.throws(
    () => parseRule('discoveryFilters', { ...base, relatedLimit: 6 }),
    RangeError,
  );
  assert.throws(() => parseRule('relatedListings', defaults), RangeError);
  for (const relatedLimit of [0, 13, 2.5, '2', null])
    assert.throws(
      () => parseRule('relatedListings', { ...base, relatedLimit }),
      RangeError,
    );
});

void test('one fresh Shop settings read respects scheduled pauses and parent controls', async (t) => {
  const f = await publishedOfferFixture();
  t.after(() => f.dispose());
  const starts = Date.now() + 60_000;
  await saveControl(f.db, 'reviewer', pause('gifts', starts));
  const select = t.mock.method(f.db, 'prepare');
  const before = await readShopDisplay(f.db, true, starts - 1);
  assert.equal(select.mock.callCount(), 1);
  assert.ok(before.giftGuide);
  assert.ok(before.ideas.length);
  const after = await readShopDisplay(f.db, true, starts);
  assert.equal(select.mock.callCount(), 2);
  assert.equal(after.giftGuide, undefined);
  assert.deepEqual(after.ideas, []);
  assert.equal(after.ordersOpen, (await readControl(f.db, 'orders', null, starts)).enabled);
  assert.equal(after.compare, (await readControl(f.db, 'productCompare', null, starts)).enabled);
  const suggestions = await readShopDisplay(f.db, false, starts);
  assert.equal(suggestions.ordersOpen, false);
  assert.deepEqual(suggestions.filterDisplay, after.filterDisplay);
  const down = { prepare() { throw new Error('unavailable'); } } as unknown as D1Database;
  const failed = await readShopDisplay(down, true);
  assert.equal(failed.ordersOpen, false);
  assert.equal(failed.giftGuide, undefined);
  assert.equal(failed.filterDisplay, undefined);
});

void test('shop names follow the schedule and other controls still decide which choices apply', async (t) => {
  const f = await publishedOfferFixture({ brand: 'Blue kiln' });
  t.after(() => f.dispose());
  const rule = initialRule('discoveryFilters');
  rule.filterDisplay!.labels.brand = { en: 'Maker label', ne: 'ब्रान्ड' };
  rule.filterDisplay!.order = [...quickFilterOrder].reverse();
  const starts = Date.now() + 60_000;
  const edit = { ...pause('discoveryFilters', starts), rule };
  await assert.rejects(saveControl(f.db, 'delegate', edit));
  await saveControl(f.db, 'reviewer', edit);
  await assert.rejects(saveControl(f.db, 'reviewer', edit), ControlConflict);
  const read = () =>
    resolveShopSearch(f.db, {
      brand: 'Blue kiln',
      size: 'Small',
      maxPrice: '500',
    });
  assert.equal((await read()).filterDisplay?.labels.brand.en, 'Brand');
  for (const key of ['brandFilters', 'sizeFilters'])
    await saveControl(f.db, 'reviewer', pause(key));
  t.mock.method(Date, 'now', () => starts);
  const result = await read();
  assert.deepEqual(result.filterDisplay, rule.filterDisplay);
  assert.deepEqual(result.selectedBrands, []);
  assert.deepEqual(result.selectedSizes, []);
  assert.equal(result.params.brand, undefined);
  assert.equal(result.params.size, undefined);
  assert.equal(result.maximumPricePaisa, 50_000);
  assert.equal(
    (await controlPanel(f.db)).history.filter(
      (row) => row.key === 'discoveryFilters',
    ).length,
    1,
  );
});

void test('other products use the current shop decision and a replaced pause stays cancelled', async (t) => {
  const f = await publishedOfferFixture();
  t.after(() => f.dispose());
  const load = (sellerId: string) =>
    otherShopProducts(
      f.db,
      { sellerId, id: 'other' },
      new PublicCatalogueRequest(f.db),
    );
  const starts = Date.now() + 60_000;
  const plan = pause('relatedListings', starts);
  await saveControl(f.db, 'reviewer', plan);
  const { setting } = await readControl(f.db, 'relatedListings', 'registered');
  assert.equal(
    (await readControl(f.db, 'relatedListings', 'registered', starts)).enabled,
    false,
  );
  const replacement = {
    ...plan,
    starts: null,
    revision: setting.revision,
    currentStart: starts,
    rule: {
      ...initialRule('relatedListings'),
      mode: 'selected',
      shops: ['registered'],
      relatedLimit: 2,
    },
  };
  await saveControl(f.db, 'reviewer', replacement);
  await assert.rejects(
    saveControl(f.db, 'reviewer', replacement),
    ControlConflict,
  );
  t.mock.method(Date, 'now', () => starts);
  assert.deepEqual(
    (await load('registered')).map((row) => row.id),
    [f.productId],
  );
  assert.equal(
    (await readControl(f.db, 'relatedListings', 'other-shop')).enabled,
    false,
  );
  assert.deepEqual(await load('other-shop'), []);
  const changes = (await controlPanel(f.db)).history.filter(
    (row) => row.key === 'relatedListings',
  );
  assert.equal(changes.length, 2);
  assert.equal(
    changes.find((change) => change.starts === starts)?.cancelled,
    true,
  );
});

void test('a Super Admin can check exact published facts, with private evidence and safe retries', async (t) => {
  const f = await checkedDiscoveryFixture(t);
  const { db, ctx, decision, sqlite, publish } = f;
  assert.equal(f.review.canVerifyFacts, true);
  assert.equal(
    (await getProductPublicationReview(db, 'delegate', f.caseId))
      .canVerifyFacts,
    false,
  );
  await assert.rejects(
    reviewProductPublication(
      db,
      { ...ctx, actorId: 'delegate' },
      { ...decision, action: 'approve_only' },
    ),
    /permission/i,
  );
  await assert.rejects(
    reviewProductPublication(db, ctx, {
      ...decision,
      checks: {
        ...decision.checks,
        facts: { ...decision.checks.facts, reference: '' },
      },
    }),
    /proof reference/,
  );
  const outcome = await publish();
  assert.deepEqual(await publish(), outcome);
  const { presentation } = await getProductPublicationReview(
    db,
    'reviewer',
    decision.caseId,
  );
  assert.equal(presentation.history[0].checkedOrigin, 1);
  assert.equal(presentation.history[0].checkedMaterials, 1);
  assert.doesNotMatch(JSON.stringify(presentation.history), /Private receipt/);
  const rows = sqlite
    .prepare(
      "SELECT review_json,public_json FROM product_publication_decisions WHERE version_id=? AND action='approve_and_publish'",
    )
    .all(decision.versionId);
  assert.equal(rows.length, 1);
  assert.match(String(rows[0].review_json), /Private receipt 192/);
  assert.doesNotMatch(
    String(rows[0].public_json),
    /Private receipt 192|private certificate/,
  );
  const filter = { verifiedOrigin: true, materials: ['Wood', 'Clay'] };
  const result = await readPublishedPage(db, filter);
  assert.equal(result.total, 1);
  assert.equal(result.products[0].originDisclosure, 'Nepal');
  const search = (criteria: string) =>
    filteredSuggestions(db, new URLSearchParams('q=cup&' + criteria));
  assert.equal(
    (await search('verifiedOrigin=1&material=Wood&material=Clay')).length,
    1,
  );
  assert.deepEqual(await search('material=Glass'), []);
  assert.deepEqual(await search('material=Clay&maxPrice=1'), []);
  assert.deepEqual(await search('banner=no-longer-offered'), []);
  assert.doesNotMatch(
    JSON.stringify(result),
    /Private receipt 192|private certificate/,
  );
  assert.equal(await countPublishedProducts(db, filter), 1);
  assert.equal(
    (await listPublishedProducts(db, { materials: ['Clay'] }))[0].id,
    f.productId,
  );
  assert.equal(await countPublishedProducts(db, { materials: ['Glass'] }), 0);
  assert.equal(
    await countPublishedProducts(db, { materials: ['Private receipt 192'] }),
    0,
  );
  await assert.rejects(
    countPublishedProducts(db, { materials: ['<invalid>'] }),
    /materials/,
  );
  const counts = await listDiscoveryCounts(db, {
    ...filter,
    materials: ['Glass'],
  });
  assert.equal(counts?.verifiedOrigin, 0);
  assert.deepEqual(counts?.materials, [
    { label: 'Clay', total: 1 },
    { label: 'Wood', total: 1 },
  ]);
  assert.deepEqual(
    await listDiscoveryCounts(db, filter).then((row) => row?.verifiedOrigin),
    1,
  );
  sqlite
    .prepare(
      "UPDATE products SET materials='Glass',origin_evidence_status='seller_declared' WHERE id=?",
    )
    .run(f.productId);
  assert.equal(await countPublishedProducts(db, { materials: ['Clay'] }), 0);
  assert.equal(await countPublishedProducts(db, { verifiedOrigin: true }), 0);
  assert.deepEqual((await listDiscoveryCounts(db))?.materials, []);
  const now = Date.now(),
    starts = now + 1000;
  await saveControl(db, 'reviewer', pause('discoveryFilters', starts), now);
  t.mock.method(Date, 'now', () => starts);
  assert.equal(await listDiscoveryCounts(db, filter), undefined);
  assert.equal((await search('verifiedOrigin=1&material=Glass')).length, 1);
  assert.equal((await readPublishedPage(db, filter)).total, 1);
  assert.equal(await countPublishedProducts(db, filter), 1);
});

void test('a shop owner needs current Super Admin access and proof to check and publish their own submission', async (t) => {
  const f = await checkedDiscoveryFixture(t);
  const { db, sqlite, decision, caseId } = f;
  const actorId = 'registered-owner';
  const ctx = { ...f.ctx, actorId };
  const view = () => getProductPublicationReview(db, actorId, caseId);
  const publish = () => reviewProductPublication(db, ctx, decision);
  sqlite.exec("INSERT INTO user_roles(user_id,role,assigned_at) VALUES('registered-owner','admin',1)");
  await assert.rejects(view(), { status: 403 });
  await assert.rejects(publish(), { status: 403 });
  const promote = () => sqlite.exec("UPDATE user_roles SET role='super_admin' WHERE user_id='registered-owner' AND role='admin'");
  promote();
  assert.equal((await view()).canVerifyFacts, true);
  await assert.rejects(
    reviewProductPublication(db, ctx, {
      ...decision,
      checks: { ...decision.checks, facts: { ...decision.checks.facts, reference: '' } },
    }),
    /proof reference/,
  );
  f.setBeforeBatch(() => sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='registered-owner' AND role='super_admin'"));
  await assert.rejects(publish());
  assert.equal(sqlite.prepare("SELECT count(*) n FROM product_publication_decisions WHERE version_id=?").get(decision.versionId)?.n, 0);
  promote();
  f.setBeforeBatch(() => sqlite.exec("UPDATE seller_profiles SET user_id='foreign' WHERE id='registered'"));
  await assert.rejects(publish(), /changed/);
  assert.equal((await view()).canVerifyFacts, false);
  await assert.rejects(publish(), /shop or product changed/);
  sqlite.exec("UPDATE seller_profiles SET user_id='registered-owner' WHERE id='registered'");
  const saved = await publish();
  assert.deepEqual(await publish(), saved);
  assert.equal(await countPublishedProducts(db, { verifiedOrigin: true, materials: ['Wood'] }), 1);
  assert.equal(sqlite.prepare('SELECT reviewed_by FROM products WHERE id=?').get(f.productId)?.reviewed_by, actorId);
  assert.equal(sqlite.prepare('SELECT owner_id FROM product_intake_drafts WHERE id=?').get(f.attached.id)?.owner_id, actorId);
});

void test('a scheduled pause blocks stale new checks, preserves earlier approval and prevents extra claims during publication', async (t) => {
  const { db, ctx, decision, publish } = await checkedDiscoveryFixture(t);
  const approved = await reviewProductPublication(
    db,
    { ...ctx, requestId: 'check-only' },
    { ...decision, action: 'approve_only' },
  );
  const now = Date.now(),
    starts = now + 1_000;
  await saveControl(db, 'reviewer', pause('verifyListingFacts', starts), now);
  t.mock.method(Date, 'now', () => starts);
  const view = await getProductPublicationReview(
    db,
    'reviewer',
    decision.caseId,
  );
  assert.equal(view.canVerifyFacts, false);
  const next = {
    ...ctx,
    expectedRevision: String(approved.revision),
    requestId: 'complete-publication',
  };
  const input = {
    ...decision,
    expectedCaseRevision: String(approved.caseRevision),
  };
  await assert.rejects(publish(), /changed/);
  await assert.rejects(reviewProductPublication(db, next, input), /paused/);
  await assert.rejects(
    reviewProductPublication(db, next, {
      ...input,
      action: 'publish_approved',
    }),
    /Only a new approval/,
  );
  await reviewProductPublication(db, next, {
    ...input,
    action: 'publish_approved',
    checks: null,
  });
  assert.equal(
    await countPublishedProducts(db, {
      verifiedOrigin: true,
      materials: ['Wood'],
    }),
    1,
  );
});

void test('each count drops just its own group and keeps fixed campaign, multi-tag, price and same-offer stock rules', async (t) => {
  const f = await publishedOfferFixture({ colours: true, brand: 'Test kiln' });
  t.after(() => f.dispose());
  const { db, sqlite } = f;
  sqlite.exec(`UPDATE products SET made_to_order=0, preparation_days=0;
    INSERT INTO occasions(id,slug,name_en,is_active,sort_order,created_at,updated_at)
      VALUES ('fest-1','festival-one','One',1,1,1,1), ('fest-2','festival-two','Two',1,1,1,1), ('invisible','hidden-festival','Hidden',0,1,1,1);`);
  for (const tag of ['fest-1', 'fest-2', 'invisible'])
    sqlite
      .prepare(
        'INSERT INTO product_occasions(product_id,occasion_id,created_at) VALUES(?,?,1)',
      )
      .run(f.productId, tag);
  const chosen = {
    query: 'Indigo',
    sizes: ['Medium'],
    brands: ['Test kiln'],
    productIds: [f.productId],
    occasionSlugs: ['festival-one', 'festival-two'],
    categorySlugs: ['fictional-cups'],
    maximumPricePaisa: 200000,
    readyToDispatch: true,
  };
  const counts = await listDiscoveryCounts(db, chosen);
  assert.equal(counts?.ready, 1);
  assert.equal(counts?.categories['fictional-cups'], 1);
  assert.deepEqual(
    { ...counts?.occasions },
    { 'festival-one': 1, 'festival-two': 1 },
  );
  assert.equal(
    (await listDiscoveryCounts(db, { ...chosen, categorySlugs: ['other'] }))
      ?.categories['fictional-cups'],
    1,
  );
  assert.equal(
    (await listDiscoveryCounts(db, { ...chosen, collectionCategory: 'other' }))
      ?.categories['fictional-cups'],
    undefined,
  );
  assert.equal(
    (await listDiscoveryCounts(db, { ...chosen, occasionSlugs: ['other'] }))
      ?.occasions['festival-one'],
    1,
  );
  for (const change of [
    { sizes: ['Large'] },
    { maximumPricePaisa: 1 },
    { productIds: [] },
    { verifiedOrigin: true },
  ]) {
    const filters = { ...chosen, ...change };
    assert.equal((await listDiscoveryCounts(db, filters))?.ready, 0);
    assert.equal(await countPublishedProducts(db, filters), 0);
  }
  await saveControl(db, 'reviewer', pause('orders'));
  assert.equal((await listDiscoveryCounts(db, chosen))?.ready, 0);
});

void test('recipient choices accept English without losing saved translations, safe search words or the gift guide dependency', async (t) => {
  assert.deepEqual(parseRecipientIdeas(undefined), recipientDefaults);
  const row = recipientDefaults[0];
  const englishOnly = recipientDefaults.slice(0, 2).map(item => ({ ...item, nepali: '', tipNe: '' }));
  assert.deepEqual(parseRecipientIdeas(englishOnly), englishOnly);
  for (const invalid of [
    [],
    [row, row],
    [{ ...row, name: '' }],
    [{ ...row, tipNe: '' }],
    [{ ...row, search: '?q=secret' }],
    [{ ...row, role: 'staff' }],
  ]) {
    assert.throws(() => parseRecipientIdeas(invalid), RangeError);
  }
  const { db } = await checkedDiscoveryFixture(t);
  const body = {
    ...pause('recipientIdeas'),
    rule: {
      mode: 'on',
      shops: [],
      checks: [],
      recipientIdeas: [{ ...row, name: 'My friend' }],
    },
  };
  await saveControl(db, 'reviewer', body);
  assert.equal(
    (await readControl(db, 'recipientIdeas')).setting.rule.recipientIdeas?.[0]
      .name,
    'My friend',
  );
  await assert.rejects(saveControl(db, 'reviewer', body), /changed/);
  await saveControl(db, 'reviewer', pause('gifts'));
  assert.equal((await readControl(db, 'recipientIdeas')).enabled, false);
});

void test('a price-only decision keeps checked facts, while a replacement listing needs its own evidence', async (t) => {
  const f = await checkedDiscoveryFixture(t);
  const first = await f.publish();
  const actorId = 'registered-owner',
    draftId = f.attached.id;
  const work = await getProductWorkspace(f.db, actorId, draftId);
  assert.ok(work.case);
  const price = await submitProductPriceRevision(
    f.db,
    {
      actorId,
      requestId: 'revise-price',
      expectedRevision: String(first.revision),
      now: f.now + 9,
    },
    {
      draftId,
      baseVersionId: first.versionId,
      expectedDraftRevision: String(work.revision),
      expectedCaseId: work.case.caseId,
      expectedCaseRevision: String(work.case.revision),
      replaceVersionId: work.case.versionId,
      offerId: 'cup',
      price: '710',
      note: 'Update the price without editing any other details.',
    },
  );
  async function approve(caseId: string, requestId: string, now: number) {
    const view = await getProductPublicationReview(f.db, 'reviewer', caseId);
    return reviewProductPublication(
      f.db,
      { ...f.ctx, requestId, now, expectedRevision: String(view.revision) },
      {
        ...f.decision,
        caseId,
        expectedCaseRevision: String(view.caseRevision),
        versionId: view.candidate.versionId,
        checks: {
          sameItem: true,
          accurateCover: true,
          eligibilityEvidence: [],
        },
      },
    );
  }
  const revised = await approve(price.caseId, 'publish-price', f.now + 10);
  const filters = { verifiedOrigin: true, materials: ['Clay'] };
  assert.equal(await countPublishedProducts(f.db, filters), 1);
  const nextDraft = await saveProductWorkspace(
    f.db,
    {
      actorId,
      requestId: 'revised-title',
      expectedRevision: String(work.revision),
      now: f.now + 11,
    },
    {
      ...f.input,
      answers: { ...f.input.answers, nameEn: 'New kind of cup' },
      privateReview: {
        originEvidenceReference: 'Fictional private certificate',
      },
    },
  );
  await rebaseProductWorkspace(
    f.db,
    {
      actorId,
      requestId: 'accept-new-base',
      expectedRevision: String(revised.revision),
      now: f.now + 12,
    },
    {
      draftId,
      publicVersionId: revised.versionId,
      expectedDraftRevision: String(nextDraft.revision),
      retainDraft: true,
    },
  );
  const pending = await submitProductIntake(
    f.db,
    {
      actorId,
      requestId: 'send-edit',
      expectedRevision: String(nextDraft.revision),
      now: f.now + 13,
    },
    {
      draftId,
      versionId: nextDraft.versionId,
      intent: 'review',
      note: 'Check the new cup details.',
      replaceVersionId: price.versionId,
      expectedCaseId: price.caseId,
      expectedCaseRevision: String(revised.caseRevision),
    },
  );
  assert.equal(await countPublishedProducts(f.db, filters), 1);
  await approve(pending.caseId, 'publish-edit', f.now + 14);
  assert.equal(await countPublishedProducts(f.db, { materials: ['Clay'] }), 0);
  assert.equal(await countPublishedProducts(f.db, { verifiedOrigin: true }), 0);
  assert.equal(
    (await listPublishedProducts(f.db))[0].originDisclosure,
    'Nepal',
  );
});
