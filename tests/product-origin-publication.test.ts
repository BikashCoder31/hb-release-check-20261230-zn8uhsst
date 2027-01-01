import assert from 'node:assert/strict';
import test from 'node:test';
import { listPublishedProductsByMaker, listWishlist, setWishlistItem } from '../lib/db/repositories/customers';
import { resolveRecentlyViewedProducts } from '../lib/db/repositories/recently-viewed';
import { confirmOfferStock } from '../lib/products/offer-inventory';
import { physicalOfferIdentity } from '../lib/products/offer-contracts';
import { reviewPriceReference } from '../lib/products/price-references';
import { getPublishedProductBySlug, listPublishedProducts, listHomepageLatestProducts } from '../lib/db/repositories/products';
import { getProductPublicationReview, reviewProductPublication } from '../lib/products/publication';
import { productPublicationFixture, publicationSnapshot } from './helpers/product-publication-fixture';
import { readyRegisteredSeller } from './helpers/ready-registered-seller';

async function withPublishedOrigin(countryOfOrigin: string, legacy = false) {
  const f = await productPublicationFixture('', Date.now() - 60_000, true, undefined, [], { countryOfOrigin });
  try {
    await readyRegisteredSeller(f, true);
    const review = await getProductPublicationReview(f.db, 'reviewer', f.sent.caseId);
    const id = review.productId;
    if (legacy) {
      f.sqlite.prepare(`INSERT INTO product_legacy_observations
        (product_id, draft_id, source_fingerprint, observed_json, created_by, created_at)
        VALUES (?, ?, ?, ?, 'registered-owner', ?)`).run(id, f.attached.id, 'a'.repeat(64),
        JSON.stringify({ product: { id, seller_id: 'registered', country_of_origin: countryOfOrigin } }), f.now);
    }
    await reviewProductPublication(f.db, {
      actorId: 'reviewer', requestId: 'publish-origin', expectedRevision: String(review.revision), now: f.now + 8,
    }, {
      caseId: f.sent.caseId, versionId: review.candidate.versionId, expectedCaseRevision: String(review.caseRevision),
      action: 'approve_and_publish', reason: 'Review the fictional cup and publish its submitted details.',
      checks: { sameItem: true, accurateCover: true, eligibilityEvidence: [] },
    });
    const stored = () => f.sqlite.prepare('SELECT * FROM products WHERE id=?').get(id)!;
    const slug = String(stored().slug);
    async function check(expected: string) {
      const before = stored();
      const detail = await getPublishedProductBySlug(f.db, slug);
      const list = await listPublishedProducts(f.db, { productIds: [id] });
      assert.equal(list.length, 1);
      const maker = (await listPublishedProductsByMaker(f.db, 'registered')).find(item => item.id === id);
      for (const result of [detail, list[0], maker]) {
        assert.ok(result);
        assert.equal(result.originDisclosure, expected);
        assert.equal('mayUsePublishedOrigin' in result, false);
        assert.equal('originEvidenceReference' in result, false);
        assert.doesNotMatch(JSON.stringify(result), /private-proof/);
      }
      assert.deepEqual(stored(), before);
    }
    return { ...f, id, stored, check };
  } catch (error) {
    f.dispose();
    throw error;
  }
}


void test('approved original and published location follow both colours through home, shop, detail, seller, saved and recent cards', async t => {
  const matrix = publicationSnapshot().offers;
  matrix.axes = [{ id: 'colour', label: 'Colour', values: [{id:'blue',label:'Blue'},{id:'cream',label:'Cream'}] }];
  matrix.offers[0] = { ...matrix.offers[0], selection: {colour:'blue'}, price:'400', compareAt:'500', browseOnly:false };
  matrix.offers.push({ ...matrix.offers[0], id:'cream-cup', selection:{colour:'cream'}, sku:'CREAM-CUP', stockFamilyKey:'cream-cup' });
  const f = await productPublicationFixture('500', Date.now() - 60000, true, matrix, [], { countryOfOrigin:'Bhaktapur, Nepal' });
  t.after(() => f.dispose());
  await readyRegisteredSeller(f, true);
  const view = await getProductPublicationReview(f.db, 'reviewer', f.sent.caseId);
  const id = view.productId;
  let revision = view.offerRevision;
  for (const row of view.candidate.snapshot.offers.offers) {
    const result = await reviewPriceReference(f.db, {
      actorId:'reviewer', requestId:'review-' + row.id, expectedRevision:String(revision), now:f.now+10,
    }, {
      productId:id, versionId:view.candidate.offerVersionId, offerId:row.id, decision:'approved',
      evidence:{ kind:'external_offer', reference:'Fictional prior offer for this colour only', sellerId:view.sellerId,
        offerId:row.id, physicalIdentity:physicalOfferIdentity(row), originalPaisa:50000,
        offeredFrom:f.now-86400000, offeredTo:f.now-1, checkedSameSellerOffer:true },
      reason:'Checked the genuine former price of this fictional colour.',
    });
    revision = result.revision;
  }
  const latest = await getProductPublicationReview(f.db, 'reviewer', f.sent.caseId);
  await reviewProductPublication(f.db, {
    actorId:'reviewer', requestId:'publish-colours', expectedRevision:String(latest.revision), now:f.now+15,
  }, {
    caseId:f.sent.caseId, versionId:latest.candidate.versionId, expectedCaseRevision:String(latest.caseRevision),
    action:'approve_and_publish', reason:'Reviewed both fictional colours and prices.',
    checks:{sameItem:true, accurateCover:true, eligibilityEvidence:[]},
  });
  for (const row of matrix.offers) {
    await confirmOfferStock(f.db, { ...f.ctx, requestId:'stock-' + row.id, now:f.now+20 }, {
      offerId:row.id, available:3, independentStockConfirmed:true, reason:'Counted available fictional cups.',
    });
  }
  await setWishlistItem(f.db,{userId:'customer',productId:id,saved:true,now:f.now+21});
  const [home] = await listHomepageLatestProducts(f.db);
  assert.equal(home?.id,id);
  const [listed] = await listPublishedProducts(f.db,{productIds:[id]});
  const detail = await getPublishedProductBySlug(f.db,home.slug);
  const [shop] = await listPublishedProductsByMaker(f.db,'registered');
  const [saved] = await listWishlist(f.db,'customer');
  const [recent] = await resolveRecentlyViewedProducts(f.db,{productIds:[id],now:Date.now(),policy:{maxItems:8,retentionDays:30}});
  for (const row of [home,listed,detail,shop,saved,recent]) {
    assert.ok(row);
    assert.equal(row.pricePaisa,40000);
    assert.equal(row.compareAtPricePaisa,50000);
    assert.equal(row.originDisclosure,'Bhaktapur, Nepal');
    assert.doesNotMatch(JSON.stringify(row),/Fictional prior offer|originSpecs|originDescription|originEvidenceReference|mayUsePublishedOrigin/);
  }
  assert.equal((await listPublishedProducts(f.db,{verifiedOrigin:true})).length,0);
});

void test('only the current published declaration can restore an older missing label on the shop and product pages', async t => {
  const f = await withPublishedOrigin(' Nepal ');
  t.after(() => f.dispose());
  assert.equal(f.stored().origin_evidence_status, 'seller_declared');
  await f.check('Nepal');
  f.sqlite.prepare("UPDATE products SET origin_evidence_status='unverified' WHERE id=?").run(f.id);
  await f.check('Nepal');
  f.sqlite.prepare("UPDATE products SET country_of_origin='India' WHERE id=?").run(f.id);
  await f.check('Not yet confirmed');
  f.sqlite.prepare(`UPDATE products SET country_of_origin='Nepal', origin_evidence_status='verified',
    origin_evidence_reference='private-proof' WHERE id=?`).run(f.id);
  await f.check('Nepal');
});

void test('an unchanged legacy default is not a declaration, even when it was copied into a reviewed workspace', async t => {
  const f = await withPublishedOrigin('NP', true);
  t.after(() => f.dispose());
  assert.equal(f.stored().origin_evidence_status, 'unverified');
  await f.check('Not yet confirmed');
});
