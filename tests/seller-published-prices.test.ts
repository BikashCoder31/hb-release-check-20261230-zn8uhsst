import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CartOfferSavings } from '../components/commerce/cart-offer-savings';
import {
  productPublicationFixture,
  publicationSnapshot,
} from './helpers/product-publication-fixture';
import { getProductWorkspace } from '../lib/products/intake-workspace';
import {
  getProductPublicationReview,
  reviewProductPublication,
} from '../lib/products/publication';
import { submitProductPriceRevision } from '../lib/products/price-revision';
import { getPublicOfferSet } from '../lib/products/public-offers';
import { reviewPriceReference } from '../lib/products/price-references';
import { physicalOfferIdentity } from '../lib/products/offer-contracts';
import { offerHead } from '../lib/products/offers';
import { productSavings } from '../lib/products/discount';
import { VARIANT_PRICING_CAPABILITY } from '../lib/products/variant-pricing';

async function keyring(original: string, variants = false) {
  const matrix = publicationSnapshot().offers;
  Object.assign(matrix.offers[0], { price: '300', stockIntent: '20' });
  if (variants) {
    matrix.axes = [
      {
        id: 'colour',
        label: 'Colour',
        values: [
          { id: 'pink', label: 'Pink' },
          { id: 'blue', label: 'Blue' },
        ],
      },
    ];
    matrix.offers[0].selection = { colour: 'pink' };
    matrix.offers.push({
      ...matrix.offers[0],
      id: 'blue',
      selection: { colour: 'blue' },
      price: '320',
      compareAt: '600',
      sku: 'KEY-BLUE',
      stockFamilyKey: 'blue',
    });
  }
  const f = await productPublicationFixture(
    original,
    Date.now() - 60000,
    true,
    matrix,
    [],
    {
      nameEn: 'Fictional flower doll key ring',
      countryOfOrigin: 'Bhaktapur, Nepal',
      unitContents: 'One key ring',
      inventoryQuantity: '20',
      returnEligible: 'no',
    },
  );
  Object.assign(f.db, { [VARIANT_PRICING_CAPABILITY]: true });
  const owner = () => getProductWorkspace(f.db, f.ctx.actorId, f.attached.id);
  let caseId = f.sent.caseId,
    clock = f.now + 10;
  const review = () => getProductPublicationReview(f.db, 'reviewer', caseId);
  const publish = async (omitDiscountOfferIds?: string[]) => {
    const r = await review();
    return reviewProductPublication(
      f.db,
      {
        actorId: 'reviewer',
        expectedRevision: String(r.revision),
        requestId: crypto.randomUUID(),
        now: ++clock,
      },
      {
        action: 'approve_and_publish',
        caseId,
        versionId: r.candidate.versionId,
        expectedCaseRevision: String(r.caseRevision),
        checks: {
          sameItem: true,
          accurateCover: true,
          eligibilityEvidence: [],
        },
        reason: 'Checked this fictional product and the exact buyer price.',
        ...(omitDiscountOfferIds ? { omitDiscountOfferIds } : {}),
      },
    );
  };
  const propose = async (price: string, compareAt?: string, id = 'cup') => {
    const w = await owner(),
      current = w.publication!,
      record = w.case!;
    const proposal = {
      draftId: w.id,
      baseVersionId: current.currentVersionId!,
      expectedDraftRevision: String(w.revision),
      expectedCaseId: record.caseId,
      expectedCaseRevision: String(record.revision),
      replaceVersionId: record.versionId,
      offerId: id,
      price,
      ...(compareAt === undefined ? {} : { compareAt }),
      note: 'Review the price against the dated fictional seller offer.',
    };
    const ctx = {
      ...f.ctx,
      requestId: crypto.randomUUID(),
      expectedRevision: String(current.revision),
      now: ++clock,
    };
    const sent = await submitProductPriceRevision(f.db, ctx, proposal);
    assert.deepEqual(
      await submitProductPriceRevision(f.db, ctx, proposal),
      sent,
    );
    caseId = sent.caseId;
    return review();
  };
  const verify = async () => {
    const r = await review();
    const head = await offerHead(f.db, r.productId);
    await reviewPriceReference(
      f.db,
      {
        actorId: 'reviewer',
        requestId: crypto.randomUUID(),
        expectedRevision: String(head!.revision),
        now: ++clock,
      },
      {
        productId: r.productId,
        versionId: r.candidate.offerVersionId,
        offerId: 'cup',
        decision: 'approved',
        reason:
          'Confirmed the exact earlier price with a dated fictional offer.',
        evidence: {
          kind: 'external_offer',
          reference: 'Fictional key ring offer in the dated test catalogue',
          sellerId: 'registered',
          offerId: 'cup',
          physicalIdentity: physicalOfferIdentity(f.input.offers.offers[0]),
          originalPaisa: 50000,
          offeredFrom: f.now - 2000,
          offeredTo: f.now - 1000,
          checkedSameSellerOffer: true,
        },
      },
    );
  };
  async function priceNow() {
    const result = await getPublicOfferSet(
      f.db,
      (await owner()).publication!.productId,
    );
    const choice = result?.offers.find((o) => o.id === 'cup');
    assert.ok(choice);
    return choice;
  }
  return { ...f, owner, publish, propose, verify, priceNow, review };
}

for (const original of ['', '500']) {
  void test(
    'a seller can add a genuine previous price after publication when it was ' +
      (original ? 'omitted' : 'left blank'),
    async () => {
      const f = await keyring(original);
      try {
        const existingOrders = f.sqlite
          .prepare('SELECT * FROM orders ORDER BY id')
          .all();
        await f.publish(original ? ['cup'] : undefined);
        const first = await f.priceNow();
        assert.equal(first.compareAtPricePaisa, null);
        assert.equal(first.pricePaisa, 31500);
        const draft = await f.owner();
        // Older published items can have an origin on file with no verification yet.
        const id = draft.publication!.productId;
        f.sqlite.prepare("UPDATE products SET origin_evidence_status='unverified' WHERE id=?").run(id);
        const origin = () => f.sqlite.prepare(
          'SELECT country_of_origin, origin_evidence_status, origin_evidence_reference FROM products WHERE id=?',
        ).get(id);
        const before = origin();
        assert.equal(before?.country_of_origin, 'Bhaktapur, Nepal');
        assert.equal(draft.publication?.current?.offers[0].compareAt, '');
        assert.equal(draft.offers.offers[0].compareAt, original);
        await assert.rejects(f.propose('300.00', ''), /actual selling|change/i);
        await assert.rejects(f.propose('300', '300'), /higher/i);
        const revision = await f.propose('300', '500');
        assert.equal(
          revision.candidate.snapshot.priceRequest?.input.note,
          'Review the price against the dated fictional seller offer.',
        );
        assert.equal(
          revision.candidate.snapshot.offers.offers[0].compareAt,
          '500',
        );
        assert.equal((await f.priceNow()).compareAtPricePaisa, null);
        await assert.rejects(f.publish(), /reference-price evidence/i);
        await f.verify();
        assert.equal((await f.priceNow()).compareAtPricePaisa, null);
        await f.publish();
        const sale = await f.priceNow();
        assert.deepEqual(origin(), before, 'A price-only review must preserve origin and its status');
        assert.equal(sale.pricePaisa, first.pricePaisa);
        assert.equal(sale.compareAtPricePaisa, 50000);
        assert.deepEqual(
          productSavings(sale.pricePaisa, sale.compareAtPricePaisa),
          { label: '37% off', savedPaisa: 18500 },
        );
        assert.equal((await f.owner()).versionId, draft.versionId);
        await f.propose('350', '');
        assert.equal((await f.priceNow()).compareAtPricePaisa, 50000);
        await f.publish();
        const updated = await f.priceNow();
        assert.ok(updated.pricePaisa > first.pricePaisa);
        assert.equal(updated.compareAtPricePaisa, null);
        assert.deepEqual(
          f.sqlite.prepare('SELECT * FROM orders ORDER BY id').all(),
          existingOrders,
        );
      } finally {
        f.dispose();
      }
    },
  );
}

void test('a verified original can be included at first publication and the seller can later change only the selling price', async () => {
  const f = await keyring('500');
  try {
    await f.verify();
    await f.publish();
    const first = await f.priceNow();
    assert.equal(first.pricePaisa, 31500);
    assert.equal(first.compareAtPricePaisa, 50000);
    const currentChoice = {
      versionId: first.versionId,
      publicVersionId: (await f.owner()).publication!.currentVersionId!,
      pricePaisa: first.pricePaisa,
      orderable: true,
    };
    const line = {
      offerId: first.id,
      offerVersionId: first.versionId,
      publicVersionId: currentChoice.publicVersionId,
      selectedOffer: first,
      currentChoice,
      quantity: 2,
      pricePaisa: first.pricePaisa,
      inventoryQuantity: 5,
      productStatus: 'published',
    };
    const savings = (item = line) =>
      renderToStaticMarkup(createElement(CartOfferSavings, { item })).replace(/<[^>]+>/g, ' ');
    assert.match(savings(), /NPR 1,000\s+37% off\s+Save NPR 370/);
    assert.equal(savings({ ...line, productStatus: 'paused' }), '');
    assert.equal(savings({ ...line, inventoryQuantity: 1 }), '');
    assert.equal(savings({ ...line, offerId: 'other' }), '');
    assert.equal(savings({ ...line, publicVersionId: 'previous' }), '');
    assert.equal(savings({ ...line, offerVersionId: 'previous' }), '');
    assert.equal(savings({ ...line, pricePaisa: 30000 }), '');
    await assert.rejects(
      f.propose('300.00', '500.00'),
      /actual selling or comparison price change/,
    );
    const request = await f.propose('320');
    assert.equal(request.candidate.snapshot.offers.offers[0].compareAt, '500');
    assert.equal((await f.priceNow()).pricePaisa, 31500);
    await f.verify();
    await f.publish();
    const updated = await f.priceNow();
    assert.equal(updated.pricePaisa, 33600);
    assert.equal(updated.compareAtPricePaisa, 50000);
  } finally {
    f.dispose();
  }
});

void test('updating one variant never revives omitted comparisons or overwrites the private draft', async () => {
  const f = await keyring('500', true);
  try {
    await f.publish(['cup', 'blue']);
    const before = await f.owner();
    const change = await f.propose('325', undefined, 'blue');
    const choices = change.candidate.snapshot.offers.offers;
    assert.deepEqual(
      choices.map((c) => [c.id, c.price, c.compareAt]),
      [
        ['cup', '300', ''],
        ['blue', '325', ''],
      ],
    );
    assert.deepEqual((await f.owner()).offers, before.offers);
    await f.publish();
    assert.deepEqual(
      (await f.owner()).publication?.current?.offers.map((c) => [
        c.id,
        c.price,
        c.compareAt,
      ]),
      [
        ['cup', '300', ''],
        ['blue', '325', ''],
      ],
    );
  } finally {
    f.dispose();
  }
});

void test('turning off price requests preserves the approved offer and blocks a new proposal', async () => {
  const f = await keyring('');
  try {
    await f.publish();
    const previous = await f.priceNow();
    const { saveControl } = await import('../lib/control-centre/management');
    await saveControl(f.db, 'reviewer', {
      key: 'prices', revision: null, currentStart: null, starts: null,
      reason: 'Use complete edits for this pilot', rule: { mode: 'off', shops: [], checks: [] },
    });
    await assert.rejects(f.propose('275'), /Price-only requests are off/);
    assert.deepEqual(await f.priceNow(), previous);
  } finally {
    f.dispose();
  }
});
