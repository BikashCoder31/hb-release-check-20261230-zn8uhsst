import assert from 'node:assert/strict';
import test from 'node:test';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { getPublishedProductBySlug, countPublishedProducts, listPublishedBrands, listPublishedSizes, readPublishedPage } from '../lib/db/repositories/products';
import { brandPanel, currentFilterBrands, reviewBrand } from '../lib/products/brand-directory';
import { reviseBrands, visibleBrand } from '../lib/products/brand-names';
import { copyPrivateTemplate, copySellerIntakeProduct } from '../lib/products/intake-starter';
import { getProductWorkspace } from '../lib/products/intake-workspace';
import { getPublicOfferSet } from '../lib/products/public-offers';
import { publishedOfferFixture } from './helpers/public-offer-fixture';
import { publicationCategory, publicationSnapshot } from './helpers/product-publication-fixture';
import { compileProductPublication } from '../lib/products/publication-contract';

void test('new listings accept only brands that fit the same field in moderation and shop filters', () => {
  const publish = (brand: string | string[]) => {
    const snapshot = publicationSnapshot();
    snapshot.answers.brand = brand;
    return compileProductPublication({ snapshot, category: publicationCategory, confirmedEligibility: [],
      media: [{ id: 'photo', state: 'ready', mimeType: 'image/png' }] });
  };
  for (const invalid of ['A'.repeat(161), 'Hill\nClay', 'Hill<Clay>', ['Brand', 'Another']]) {
    assert.throws(() => publish(invalid), /Enter one brand name/);
  }
  for (const name of ['A'.repeat(160), 'हस्तकला', 'Unbranded', '']) {
    assert.equal(publish(name).details.brand, name);
  }
});

void test('brand groups stay flat and can be separated without exposing a hidden brand',()=>{
  const group=reviseBrands([],'merge','Peak Goods','Peak');
  const all=reviseBrands(group,'merge','Peak','Hill Goods');
  assert.equal(visibleBrand('  PEAK    Goods ',all),'Hill Goods');
  assert.throws(()=>reviseBrands(all,'merge','Hill Goods','Peak Goods'));
  assert.throws(()=>reviseBrands(all,'merge','Peak Clay','Unbranded'));
  assert.throws(()=>reviseBrands(all,'hide','unbranded'));
  const hidden=reviseBrands(all,'hide','Hill Goods');
  assert.equal(visibleBrand('Peak Goods',hidden),'');
  const split=reviseBrands(hidden,'separate','Peak Goods');
  assert.equal(visibleBrand('Peak Goods',split),'');
  const shown=reviseBrands(split,'restore','Peak Goods');
  assert.equal(visibleBrand('Peak Goods',shown),'Peak Goods');
  assert.equal(visibleBrand('Peak',shown),'');
});

void test('approved brand merges, pauses, retries, visibility and filters share a name without editing seller answers',async t=>{
  const f=await publishedOfferFixture({brand:'HillClay',colours:true,sizeGuide:'Width 22 cm'});
  t.after(()=>f.dispose());
  const db=f.db;
  const before=await brandPanel(db);
  assert.equal(before.rows.find(row=>row.name==='HillClay')?.total,1);
  const pageBrand=async()=> (await getPublishedProductBySlug(db,f.slug))?.offerSet?.details?.brand;
  const body={name:'HillClay',target:'Hill Clay',revision:before.revision,requestId:'merge-hill-clay',decision:'merge',reason:'Two spellings of our fictional brand'};
  await assert.rejects(reviewBrand(db,'delegate',body));
  await assert.rejects(reviewBrand(db,'registered-owner',body));
  await reviewBrand(db,'reviewer',body);
  await reviewBrand(db,'reviewer',body);
  assert.equal(await pageBrand(),'Hill Clay');
  const state=await brandPanel(db);
  assert.equal(state.history.length,1);
  assert.deepEqual(state.rows.find(row=>row.name==='Hill Clay')?.aliases,['HillClay']);
  const draft=await getProductWorkspace(db,'registered-owner',f.attached.id);
  assert.equal(draft.answers.brand,'HillClay');
  assert.equal(draft.publicBrand,'Hill Clay');
  const publishedBefore=f.sqlite.prepare('SELECT * FROM products WHERE id=?').get(f.productId);
  const fromProduct=await copySellerIntakeProduct(db,{...f.ctx,requestId:'brand-product-copy'},'registered',f.productId);
  const copied=await getProductWorkspace(db,'registered-owner',fromProduct.id);
  assert.equal(copied.answers.brand,'HillClay');
  assert.equal(copied.publicBrand,'Hill Clay');
  assert.equal(copied.answers.sizeGuide,'Width 22 cm');
  assert.deepEqual(copied.mediaIds,[]);
  assert.equal(copied.case,null);
  assert.equal(copied.publication,null);
  assert.equal(copied.offers.offers[0].sku,'');
  assert.equal(copied.offers.offers[0].stockIntent,'');
  assert.deepEqual(f.sqlite.prepare('SELECT * FROM products WHERE id=?').get(f.productId),publishedBefore);
  await assert.rejects(copyPrivateTemplate(db,{...f.ctx,expectedRevision:String(draft.revision),requestId:'copy-published-as-draft'},'registered',draft.id));
  assert.deepEqual(await listPublishedBrands(db,{sizes:['Medium']}),[{label:'Hill Clay',total:1}]);
  assert.deepEqual((await listPublishedSizes(db,{brands:['Hill Clay'],query:'indigo'})).map(row=>row.label),['Medium']);
  assert.deepEqual(await currentFilterBrands(db,['hillclay','Hill Clay']),['Hill Clay']);
  assert.equal(await countPublishedProducts(db,{brands:['hillclay']}),1);
  assert.equal((await readPublishedPage(db,{brands:['Hill Clay'],sizes:['Large']})).products[0].inventoryQuantity,2);
  assert.equal(await countPublishedProducts(db,{brands:['missing']}),0);
  const policy=async(key:'brandFilters'|'brandManagement',mode:'paused'|'on')=>{
    const {setting}=await readControl(db,key);
    await saveControl(db,'reviewer',{key,rule:{mode,shops:[],checks:[]},reason:'Testing a temporary pause',revision:setting.revision,starts:null,currentStart:null});
  };
  const hide={...body,name:'Hill Clay',requestId:'hide-hill-clay',decision:'hide',revision:state.revision};
  await assert.rejects(reviewBrand(db,'reviewer',{...hide,revision:null}),/list changed/);
  await policy('brandManagement','paused');
  await assert.rejects(reviewBrand(db,'reviewer',hide),/paused/);
  await reviewBrand(db,'reviewer',body);
  assert.equal(await pageBrand(),'Hill Clay');
  await policy('brandManagement','on');
  const control=await readControl(db,'brandManagement');
  f.setBeforeBatch(()=>void f.sqlite.prepare('UPDATE marketplace_settings SET value=? WHERE `key`=?').run(
    JSON.stringify({...control.setting,revision:'race',rule:{mode:'paused',shops:[],checks:[]}}),'control:brandManagement'));
  await assert.rejects(reviewBrand(db,'reviewer',hide));
  assert.equal(await pageBrand(),'Hill Clay');
  await policy('brandManagement','on');
  await reviewBrand(db,'reviewer',hide);
  assert.equal(await pageBrand(),undefined);
  const fromDraft=await copyPrivateTemplate(db,{...f.ctx,requestId:'copy-with-hidden-brand',expectedRevision:String(copied.revision)},'registered',copied.id);
  const privateCopy=await getProductWorkspace(db,'registered-owner',fromDraft.id);
  assert.equal(privateCopy.answers.brand,'HillClay');
  assert.equal(privateCopy.publicBrand,'');
  assert.equal((await getPublicOfferSet(db,f.productId))?.details?.brand,undefined);
  assert.deepEqual(await listPublishedBrands(db),[]);
  assert.equal(await countPublishedProducts(db,{brands:['HillClay']}),0);
  await policy('brandFilters','paused');
  assert.equal(await countPublishedProducts(db,{brands:['Missing']}),1);
  await reviewBrand(db,'reviewer',{...hide,decision:'restore',revision:(await brandPanel(db)).revision,requestId:'restore-clay'});
  assert.equal(await pageBrand(),'Hill Clay');
  assert.deepEqual(await listPublishedBrands(db),[]);
  await policy('brandFilters','on');
  assert.deepEqual(await listPublishedBrands(db),[{label:'Hill Clay',total:1}]);
});
