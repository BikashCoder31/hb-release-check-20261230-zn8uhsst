import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { chromium, type Locator } from 'playwright';
import { readControl, showControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { packedWeightSchemaAvailable } from '../lib/shipping/packed-weight-storage';
import { getCategoryDetailGroups } from '../lib/products/category-contracts';
import { getProductWorkspace, saveProductWorkspace } from '../lib/products/intake-workspace';
import { recoverFirstProductSave } from '../lib/products/intake-starter';
import { sellerProductPreview } from '../lib/products/seller-product-preview';
import { shopExchangeOffers } from '../lib/products/public-offers';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { completeVersionFixture } from './helpers/complete-version-fixture';

void test('guided seller saves recover only the right draft, require a count confirmation and preserve packed grams for each choice', async () => {
  const bundle = await build({
    bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'guided-choices', setup(b) {
      stubFixtureLink(b);
      stubFixtureImage(b);
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'guided-choices' }));
      b.onLoad({ filter: /.*/, namespace: 'guided-choices' }, () => ({ contents: 'export function useRouter(){return {}}' }));
    } }],
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ProductIntakeWorkspace} from './components/seller/product-intake-workspace';
      createRoot(document.body).render(<main className="p-4"><ProductIntakeWorkspace actorId="registered-owner"
        guided studio listingGuides sizeChartImages={window.fixture.charts} tradingName="Fictional shop" packedWeightAvailable maxPackedWeightGrams={15000} categories={[]} occasions={window.fixture.occasions}
        initial={window.fixture.initial} initialCategoryModel={window.fixture.category} /></main>);
    ` },
  });
  const styles = await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8'))
    .replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);\n@source '../components';\n@source '../app';"),
    { from: 'app/globals.css' });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const f = await completeVersionFixture();
  try {
    assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''));
    // The legacy test preload skips 0168. The complete fixture already includes it.
    if (!await packedWeightSchemaAvailable(f.db)) {
      f.sqlite.exec(await readFile(new URL('../drizzle/0168_packed_parcel_weight.sql', import.meta.url), 'utf8'));
    }
    assert.equal(await packedWeightSchemaAvailable(f.db), true, 'Packed weight must be available before rendering the editor.');
    const actorId = 'registered-owner', sellerId = 'registered';
    const category = await getCategoryDetailGroups(f.db, null);
    const occasions = [
      {id:'test-birthday', nameEn:'Birthday', nameNe:'जन्मदिनका उपहार'},
      {id:'test-wedding', nameEn:'Wedding', nameNe:'विवाहका उपहार'},
      {id:'test-mothers-day', nameEn:'Mother’s Day', nameNe:'आमाको मुख हेर्ने दिन'},
      {id:'test-valentines-day', nameEn:'Valentine’s Day', nameNe:''},
    ];
    const addOccasion = f.sqlite.prepare('INSERT INTO occasions(id,slug,name_en,name_ne,is_active,sort_order,created_at,updated_at) VALUES(?,?,?,?,1,?,1,1)');
    occasions.forEach(({id,nameEn,nameNe},index)=>addOccasion.run(id,id,nameEn,nameNe,index));
    const setCharts = async (mode:'on'|'paused')=>{
      const key='sizeChartImages', {setting}=await readControl(f.db,key);
      await saveControl(f.db,'reviewer',{key,rule:{mode,shops:[],checks:[]},reason:'Test this chart edit',revision:setting.revision,starts:null,currentStart:null});
    };
    let now = f.now;
    for (const width of [320, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 840 }, offline: true, serviceWorkers: 'block' });
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(6000);
      let lost = true;
      const read = (id: string) => getProductWorkspace(f.db, actorId, id);
      const checkedPrices: number[] = [];
      const capture = async (section: Locator, filename: string) => {
        const output = process.env.HB_PRODUCT_SCREENSHOTS;
        if (!output || width !== 1280) return;
        await mkdir(output,{recursive:true});
        for (const pixels of [390,820,1440]) {
          await page.setViewportSize({width:pixels,height:844});
          await section.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
          await page.screenshot({path:output+'/'+filename+'-'+pixels+'.png',animations:'disabled'});
        }
        await page.setViewportSize({width,height:840});
      };
      await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        const query = url.searchParams;
        if (request.isNavigationRequest()) {
          const id = query.get('draftId') || await recoverFirstProductSave(f.db, actorId, sellerId, query.get('saveId') ?? '');
          const initial = id ? await read(id) : null;
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><style>' + styles.css + '</style><body><script>window.fixture='
            + JSON.stringify({initial, category, occasions, charts:await showControl(f.db,'sizeChartImages',sellerId)}) + '</script><script src="/app.js"></script></body>' });
        }
        if (url.pathname === '/app.js') return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
        if (url.pathname === '/api/seller/product-intakes/media') {
          const body = await new Response(new Uint8Array(request.postDataBuffer()!),{headers:request.headers()}).formData();
          assert.equal(body.get('purpose'),'size-chart');
          const id='sizechart_'+width, draftId=body.get('draftId'), requestId=body.get('requestId');
          assert.ok(typeof draftId==='string' && typeof requestId==='string');
          f.sqlite.prepare("INSERT INTO product_intake_media(id,draft_id,owner_id,request_id,object_key,mime_type,size_bytes,original_name,content_digest,state,created_at,completed_at) VALUES(?,?,?, ?,?,'image/png',100,'chart.png',?,'ready',1,1)")
            .run(id,draftId,actorId,requestId,'private/'+id,id);
          return route.fulfill({json:{id}});
        }
        if (url.pathname.startsWith('/api/seller/product-intakes/media/')) return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"></svg>'});
        if (url.pathname !== '/api/seller/product-intakes/workspace') return route.abort();
        if (query.has('categoryId')) return route.fulfill({json:category});
        if (query.has('categories')) return route.fulfill({json:{categories:[]}});
        if (query.has('exchangePrice')) {
          const price = Number(query.get('exchangePrice'));
          checkedPrices.push(price);
          const choices = await shopExchangeOffers(f.db,sellerId,query.get('excludeProduct')??'',price,now);
          return route.fulfill({json:{matches:choices.map(({label,available})=>({label,available}))}});
        }
        if (request.method() === 'GET') return route.fulfill({json:await read(query.get('draftId')!)});
        const { action, requestId, expectedRevision, ...input } = request.postDataJSON();
        assert.equal(action, 'save');
        assert.ok(!('invalidChoiceWeights' in input));
        try {
          const saved = await saveProductWorkspace(f.db, {actorId, requestId, expectedRevision, now:++now}, {...input,sellerId});
          if (lost) { lost=false; return route.abort(); }
          return route.fulfill({json:saved});
        } catch (error) {
          return route.fulfill({status:(error as {status:number}).status ?? 503,json:{error:String(error)}});
        }
      });
      await page.goto('https://guided.test/?start=new');
      const step = (n: number) => page.getByRole('button',{name:new RegExp('^Step '+n+':')}).click();
      const save = async () => {
        await page.getByRole('button',{name:'Save draft',exact:true}).click();
        await page.getByText('Draft saved',{exact:true}).waitFor();
      };
      await step(2);
      const name = page.locator('#intake-nameEn');
      assert.equal(await page.getByText('Try AI help',{exact:true}).count(),0);
      await name.fill('Blue cup');
      await page.getByRole('button',{name:'Save draft',exact:true}).click();
      await page.getByRole('button',{name:'Retry same save'}).waitFor();
      const key = new URL(page.url()).searchParams.get('saveId')!;
      assert.ok(key);
      assert.equal(await recoverFirstProductSave(f.db, 'foreign', sellerId, key), null);
      assert.equal(await recoverFirstProductSave(f.db, actorId, 'maker', key), null);
      assert.equal(await recoverFirstProductSave(f.db, actorId, sellerId, 'unknown-save'), null);
      const id = await recoverFirstProductSave(f.db, actorId, sellerId, key);
      assert.ok(id);
      await page.reload();
      await step(2);
      assert.equal(await name.inputValue(),'Blue cup');
      assert.equal(new URL(page.url()).searchParams.get('draftId'),id);
      assert.equal(new URL(page.url()).searchParams.get('saveId'),null);
      const giftChoices = page.getByRole('region',{name:'Gift occasions',exact:true});
      for (const {nameEn} of occasions) await giftChoices.getByRole('checkbox',{name:nameEn,exact:true}).check();
      assert.doesNotMatch(await giftChoices.innerText(), /\p{Script=Devanagari}/u);
      await page.getByLabel('What can buyers choose?',{exact:true}).selectOption('size');
      const policy = page.locator('#studio-returnEligible');
      await policy.getByRole('radio',{name:'Exchanges only',exact:true}).check();
      await page.getByRole('button',{name:'Go to Price & stock',exact:true}).click();
      const addSize = async (label:string) => {
        await page.getByRole('textbox',{name:'Size name',exact:true}).fill(label);
        await page.getByRole('button',{name:'Add size',exact:true}).last().click();
      };
      await addSize('Small');
      await addSize('Large');
      const first = page.getByRole('group',{name:'Choice 1',exact:true});
      const second = page.getByRole('group',{name:'Choice 2',exact:true});
      const stock = 'Items ready to sell';
      await first.getByLabel('Selling price (NPR)',{exact:true}).fill('1750');
      await first.getByLabel(stock,{exact:true}).fill('4');
      assert.equal(await second.getByLabel(stock,{exact:true}).inputValue(),'');
      await page.getByText('Same for all',{exact:true}).click();
      await page.getByRole('checkbox',{name:/Your price/}).check();
      await page.getByRole('checkbox',{name:/Stock · 4/}).check();
      const apply = page.getByRole('button',{name:'Apply to all 2 choices'});
      assert.equal(await apply.isDisabled(),true);
      await page.getByRole('checkbox',{name:/I counted 8 in total/}).check();
      await first.getByLabel(stock,{exact:true}).fill('3');
      assert.equal(await apply.isDisabled(),true);
      await page.getByRole('checkbox',{name:/I counted 6 in total/}).check();
      await apply.click();
      assert.equal(await second.getByLabel(stock,{exact:true}).inputValue(),'3');
      await second.getByLabel(stock,{exact:true}).fill('2');
      assert.equal(await second.getByLabel('Selling price (NPR)',{exact:true}).inputValue(),'1750');
      const prices = page.getByRole('region',{name:'Price and stock',exact:true});
      const matches = prices.getByRole('list',{name:'Exchange matches',exact:true});
      await matches.getByRole('listitem').filter({hasText:/Small.*Large/}).waitFor();
      await matches.getByRole('listitem').filter({hasText:/Large.*Small/}).waitFor();
      assert.equal(await page.locator('#offers-exchangeColours').count(),0);
      await prices.getByRole('button',{name:'Change return eligibility',exact:true}).click();
      await page.getByRole('region',{name:'About it',exact:true}).getByText('Eligible sizes · Small and Large',{exact:true}).waitFor();
      assert.equal(await policy.getByRole('radio',{checked:true}).inputValue(),'exchanges');
      await page.locator('#studio-productMode').selectOption('fixed');
      await page.getByText(/Your prices and stock are unchanged/).waitFor();
      assert.equal(await page.locator('#studio-productMode').inputValue(),'size');
      await step(4);
      await page.getByText('One colour for every buyer.').waitFor();
      await page.locator('#studio-countryOfOrigin').fill('Nepal');
      const brandField=page.locator('#studio-brand');
      await page.getByRole('button',{name:'Use my shop name · Fictional shop'}).click();
      assert.equal(await brandField.inputValue(),'Fictional shop');
      await page.getByRole('button',{name:'No brand',exact:true}).click();
      assert.equal(await brandField.inputValue(),'Unbranded');
      await page.getByRole('button',{name:'Enter another brand'}).click();
      assert.ok(await brandField.evaluate(element=>element===document.activeElement));
      await brandField.fill('Fictional studio');
      await page.getByText('See a size example',{exact:true}).click();
      await page.getByRole('cell',{name:'50.80',exact:true}).waitFor();
      await page.getByText('Buyers choose from the sizes in Step 3.').waitFor();
      await page.getByLabel(/armpit to armpit/).waitFor();
      const chart=page.getByLabel('Add size chart');
      await chart.setInputFiles({name:'chart.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')});
      await page.getByRole('img',{name:'Your size chart'}).waitFor();
      await page.getByRole('textbox',{name:'Width (cm) for Large'}).fill('25.4');
      await save();
      const withChart=await read(id);
      assert.deepEqual(withChart.mediaIds,['sizechart_'+width]);
      assert.ok(withChart.guidance.publication.some(issue=>issue.field==='coverImage'));
      assert.match(String(withChart.answers.sizeGuide),/Large: Width 25.4 cm/);
      await step(5);
      const preview=page.getByRole('region',{name:'How customers will see your product page'});
      const previewGuide=preview.getByRole('region',{name:'Size guide',exact:true});
      const checkDetails = async () => {
        const row = (label: string) => preview.locator('dt').filter({hasText:label}).locator('..').locator('dd');
        assert.equal(await row('Gift occasions').innerText(), 'Birthday, Wedding, Mother’s Day, Valentine’s Day');
        assert.equal(await row('Country of origin').innerText(), 'Nepal');
      };
      await checkDetails();
      const output = process.env.HB_PRODUCT_SCREENSHOTS;
      if (output) {
        await mkdir(output, {recursive:true});
        const details = preview.getByRole('heading',{name:'The details',exact:true}).locator('..');
        const rows = details.locator(':scope > dl');
        await rows.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
        const box = await rows.boundingBox();
        const title = await details.boundingBox();
        assert.ok(box && title);
        const clip = {x:box.x-10,y:title.y-10,width:box.width+20,height:box.y+box.height-title.y+20};
        await page.screenshot({clip,path:output+'/english-details-'+width+'.png',animations:'disabled'});
      }
      const previewChart=previewGuide.getByRole('img',{name:'Size chart for Blue cup'});
      await previewChart.waitFor();
      await capture(previewGuide,'chart-on');
      await setCharts('paused');
      await page.reload();
      await step(4);
      await page.getByRole('img',{name:'Your size chart'}).waitFor();
      await page.getByText(/Chart photos are off for this shop/).waitFor();
      await step(5);
      await previewGuide.getByText('Width 25.4 cm',{exact:true}).waitFor();
      await checkDetails();
      assert.equal(await previewChart.count(),0);
      assert.equal(await previewGuide.getByRole('link').count(),0);
      await capture(previewGuide,'chart-paused');
      await step(4);
      assert.equal(await page.getByLabel('Replace size chart').count(),0);
      await page.getByRole('button',{name:'Remove chart from this draft'}).click();
      await save();
      assert.deepEqual((await read(id)).mediaIds,[]);
      await setCharts('on');
      const shared = page.locator('#intake-packedWeightGrams');
      const unit = page.getByRole('combobox',{name:'Unit for Shared packed weight'});
      await shared.fill('0.45');
      await unit.selectOption('g');
      assert.equal(await shared.inputValue(),'450');
      await unit.selectOption('kg');
      assert.equal(await shared.inputValue(),'0.45');
      await page.getByText('Packed weight for each choice (2)',{exact:true}).click();
      const large = page.getByRole('textbox',{name:/Large.*packed weight/});
      await large.fill('15.001');
      await step(5);
      await page.locator('#product-check-title').locator('..').getByRole('button',{name:/Large.*over 15 kg/}).click();
      // The guided step moves focus on the next animation frame.
      await page.waitForFunction(el => el === document.activeElement, await large.elementHandle());
      await large.fill('1.0005');
      assert.equal(await large.getAttribute('aria-invalid'),'true');
      await large.fill('0.625');
      await save();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const work = await read(id);
      assert.equal(work.answers.brand,'Fictional studio');
      assert.deepEqual(work.offers.offers.map(row=>row.stockIntent),['3','2']);
      assert.equal(work.answers.returnEligible,'no');
      assert.equal(work.answers.exchangeEligible,'yes');
      assert.equal(work.answers.exchangeShopProduct,undefined);
      assert.equal(work.answers.exchangeSizes,'all');
      assert.equal(work.answers.exchangeColours,undefined);
      assert.equal(work.packedWeightGrams,450);
      assert.deepEqual(work.offers.offers.map(row=>row.packedWeightGrams),[undefined,625]);
      const { product } = sellerProductPreview(work,{id,sellerId,categoryName:'Cups',tradingName:'Fictional shop',launchPricing:false,uploads:[]});
      assert.deepEqual(product.offerSet?.offers.map(row=>row.packedWeightGrams),[450,625]);
      await page.reload();
      await step(4);
      await page.getByText('Packed weight for each choice (2)',{exact:true}).click();
      assert.equal(await large.inputValue(),'0.625');
      await page.getByRole('button',{name:'Use 450 g for all 2 choices'}).click();
      await save();
      const saved = await read(id);
      assert.ok(saved.offers.offers.every(row=>row.packedWeightGrams==null));
      await saveProductWorkspace(f.db,{actorId,requestId:'second-tab-'+width,expectedRevision:String(saved.revision),now:++now},{
        sellerId,draftId:id,categoryId:null,offers:saved.offers,answers:{...saved.answers,nameEn:'Newer name'},mediaIds:[],privateReview:{},
      });
      await step(2);
      await name.fill('Old tab change');
      await page.getByRole('button',{name:'Save draft',exact:true}).click();
      await page.getByRole('button',{name:'Use saved details'}).click();
      assert.equal(await name.inputValue(),'Newer name');
      assert.equal((await read(id)).answers.nameEn,'Newer name');
      // Only two of the three sizes share a price. Show the excluded size before sending.
      assert.equal(await policy.getByRole('radio',{checked:true}).inputValue(),'exchanges');
      await step(3);
      await addSize('Medium');
      const third = page.getByRole('group',{name:'Choice 3',exact:true});
      const price = third.getByLabel('Selling price (NPR)',{exact:true});
      await price.fill('1850');
      await third.getByLabel(stock,{exact:true}).fill('1');
      await save();
      await page.reload();
      await step(3);
      await matches.getByRole('listitem').filter({hasText:/Medium.*No matching choice/}).waitFor();
      const small = matches.getByRole('listitem').filter({hasText:/^Small.*Large/});
      assert.doesNotMatch(await small.innerText(),/Medium/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await capture(matches,'variant-policy');
      await price.fill('1750');
      assert.match(await small.innerText(),/Medium/);
      assert.equal(await matches.getByText(/No matching choice/).count(),0);
      // The seller can narrow that set even when all prices match.
      await step(2);
      await page.locator('#studio-exchangeSizes').selectOption('pick');
      await page.getByRole('checkbox',{name:'Medium',exact:true}).uncheck();
      await step(3);
      assert.doesNotMatch(await small.innerText(),/Medium/);
      await matches.getByRole('listitem').filter({hasText:/Medium.*No matching choice/}).waitFor();
      await save();
      assert.deepEqual((await read(id)).answers.exchangeSizes,['Small','Large']);

      // A seller can combine size changes and shop swaps, or keep either independently.
      await step(2);
      const sizes = page.locator('#studio-exchangeSizes');
      const shop = page.locator('#studio-exchangeShopProduct');
      await policy.getByRole('radio',{name:'Returns and exchanges',exact:true}).check();
      assert.equal(await shop.isChecked(),false);
      await shop.check();
      await save();
      await page.reload();
      await step(2);
      assert.equal(await policy.getByRole('radio',{checked:true}).inputValue(),'both');
      assert.equal(await shop.isChecked(),true);
      assert.equal(await sizes.inputValue(),'pick');
      assert.equal(await page.getByRole('checkbox',{name:'Medium',exact:true}).isChecked(),false);
      const combined = (await read(id)).answers;
      assert.equal(combined.returnEligible,'yes');
      assert.equal(combined.exchangeEligible,'yes');
      assert.equal(combined.exchangeShopProduct,'yes');
      assert.deepEqual(combined.exchangeSizes,['Small','Large']);
      await capture(shop,'combined-policy');
      await step(3);
      await price.fill('1850');
      await matches.getByRole('listitem').filter({hasText:/Small.*Large/}).waitFor();
      const checkPrice = prices.getByLabel('Check matches for',{exact:true});
      const check = prices.getByRole('button',{name:'Check matching products',exact:true});
      const noMatches = prices.getByText(/No match in stock right now/);
      for (const amount of [175000,185000]) {
        await checkPrice.selectOption(String(amount));
        assert.equal(await noMatches.count(),0);
        await check.click();
        await noMatches.waitFor();
      }
      assert.deepEqual(checkedPrices,[175000,185000]);
      await step(2);
      await sizes.selectOption('');
      await save();
      const shopOnly = (await read(id)).answers;
      assert.equal(shopOnly.exchangeShopProduct,'yes');
      assert.ok(!shopOnly.exchangeSizes);
      await step(3);
      assert.equal(await matches.count(),0);
      assert.equal(await check.isVisible(),true);
      await step(2);
      await sizes.selectOption('all');
      await shop.uncheck();
      await save();
      const sizeOnly = (await read(id)).answers;
      assert.equal(sizeOnly.exchangeSizes,'all');
      assert.notEqual(sizeOnly.exchangeShopProduct,'yes');
      assert.equal(sizeOnly.returnEligible,'yes');
      await step(3);
      assert.equal(await check.count(),0);
      assert.equal(await matches.isVisible(),true);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {
    await browser.close();
    f.dispose();
  }
});
