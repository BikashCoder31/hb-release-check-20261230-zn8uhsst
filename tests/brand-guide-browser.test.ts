import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { listSellerIntakeStarter } from '../lib/products/intake-starter';
import { getProductWorkspace, saveProductWorkspace } from '../lib/products/intake-workspace';
import { getCategoryDetailGroups } from '../lib/products/category-contracts';
import { brandPanel } from '../lib/products/brand-directory';
import { listPublishedBrands } from '../lib/db/repositories/products';
import { publishedOfferFixture } from './helpers/public-offer-fixture';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';

declare global {var brandGuideDb:D1Database;}
registerHooks({resolve(specifier,context,next){
  const mocks:Record<string,string>={
    'cloudflare:workers':'export const env={get DB(){return globalThis.brandGuideDb}};',
    '@/lib/auth/seller-center':"export class SellerCenterAuthorizationError extends Error{};export async function requireSellerCenterApi(){return {userId:'registered-owner',sellerId:'registered'}}",
    '@/lib/auth/staff':"export class StaffAuthorizationError extends Error{};export async function requireStaffApi(_,options){return {id:options.intendedActorId,role:options.intendedActorId==='reviewer'?'super_admin':'admin'}}",
  };
  return mocks[specifier]?{url:'data:text/javascript,'+encodeURIComponent(mocks[specifier]),shortCircuit:true}:next(specifier,context);
}});

void test('Super Admin changes and seller guide copies reach the matching shop on phone and desktop',async t=>{
  const f=await publishedOfferFixture({brand:'HillClay',sizeGuide:'Medium: Width 25.4 cm'});
  t.after(()=>f.dispose());
  assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row=>row.file===''));
  globalThis.brandGuideDb=f.db;
  const admin=await import('../app/api/admin/products/brands/route');
  const seller=await import('../app/api/seller/product-intakes/workspace/route');
  const origin='https://guides.test';
  const post=(actor:string,site=origin)=>new Request(origin+'/api/admin/products/brands',{method:'POST',headers:{origin:site,'x-hastabazaar-actor':actor,'Content-Type':'application/json'},body:'{}'});
  assert.equal((await admin.POST(post('delegate'))).status,403);
  assert.equal((await admin.POST(post('reviewer','https://other.test'))).status,403);
  const bundle=await build({bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'isolated-browser',setup(b){
      stubFixtureLink(b);stubFixtureImage(b);
      b.onResolve({filter:/^next\/navigation$/},()=>({path:'nav',namespace:'nav'}));
      b.onLoad({filter:/.*/,namespace:'nav'},()=>({contents:'export function useRouter(){return {}}'}));
    }}],
    stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {BrandEditor} from './components/admin/brand-editor';
      import {ControlCentre} from './components/admin/control-centre';
      import {ProductIntakeWorkspace} from './components/seller/product-intake-workspace';
      import {ProductIntakeStart} from './components/seller/product-intake-start';
      const {initial,category,brands,starter}=window.fixture;
      createRoot(document.body).render(<main className="min-w-0 p-4">{location.pathname==='/admin/control-centre'?
        <ControlCentre actor="reviewer" initial={window.fixture.controls}/>:location.pathname==='/admin'?
        <BrandEditor actor="reviewer" initial={brands}/>:location.pathname==='/start'?
        <ProductIntakeStart actorId="registered-owner" copyGuides {...starter}/>:
        <ProductIntakeWorkspace actorId="registered-owner" initial={initial} initialCategoryModel={category}
          guided studio listingGuides sizeGuideLibrary sizeChartImages tradingName="Fictional shop" categories={[]} occasions={[]}/>}</main>);`}});
  const style=await postcss([tailwind()]).process((await readFile('app/globals.css','utf8'))
    .replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);\n@source '../components';"),{from:'app/globals.css'});
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const category=await getCategoryDetailGroups(f.db,null);
  for(const width of [320,1280]){
    const draft=await saveProductWorkspace(f.db,{...f.ctx,requestId:'guide-destination-'+width,now:f.now+500},
      {sellerId:'registered',draftId:null,categoryId:null,answers:{nameEn:'Blue cup',brand:'HillClay',condition:'new'},
        offers:{axes:[],offers:[]},mediaIds:[],privateReview:{}});
    const work=()=>getProductWorkspace(f.db,'registered-owner',draft.id);
    const page=await browser.newPage({viewport:{width,height:840},offline:true,serviceWorkers:'block'});
    const failures:string[]=[];
    page.on('pageerror',error=>failures.push(error.message));
    page.setDefaultTimeout(8000);
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.isNavigationRequest())return route.fulfill({contentType:'text/html',body:'<!doctype html><style>'+style.css+'</style><body><script>window.fixture='+
        JSON.stringify({initial:url.searchParams.has('draftId')?await getProductWorkspace(f.db,'registered-owner',url.searchParams.get('draftId')!):await work(),
          controls:url.pathname==='/admin/control-centre'?await controlPanel(f.db):null,
          category,brands:await brandPanel(f.db),starter:url.pathname==='/start'?await listSellerIntakeStarter(f.db,'registered-owner','registered'):null})+'</script><script src="/fixture.js"></script></body>'});
      if(url.pathname==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
      if(!url.pathname.startsWith('/api/'))return route.abort();
      if(url.pathname==='/api/admin/control-centre'){
        assert.equal(req.headers()['x-hastabazaar-actor'],'reviewer');
        await saveControl(f.db,'reviewer',req.postDataJSON());
        return route.fulfill({json:await controlPanel(f.db)});
      }
      const request=new Request(url,{method:req.method(),headers:req.headers(),body:req.postData()??undefined});
      const response=url.pathname==='/api/admin/products/brands'?await admin.POST(request):
        req.method()==='GET'?await seller.GET(request):await seller.POST(request);
      if(!response.ok)failures.push(url.pathname+' '+response.status+' '+await response.clone().text());
      return route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    const old=width===320?'HillClay':'Hill Clay';
    const target=width===320?'Hill Clay':'Hill Studio';
    await page.goto(origin+'/admin');
    await page.getByRole('button',{name:'Review '+old,exact:true}).click();
    await page.getByRole('combobox',{name:'Change',exact:true}).selectOption('merge');
    await page.getByLabel('Name to keep').fill(target);
    await page.getByLabel('Why are you making this change?').fill('Checked two spellings on the same label');
    assert.ok(await fits());
    await page.getByRole('button',{name:'Save brand change'}).click();
    await page.getByText('Brand saved. Check the history below.').waitFor();
    assert.deepEqual(await listPublishedBrands(f.db),[{label:target,total:1}]);
    await page.goto(origin+'/seller');
    const step=(n:number)=>page.getByRole('button',{name:new RegExp('^Step '+n+':')}).click();
    await step(2);
    assert.equal(await page.locator('#intake-brand').inputValue(),'HillClay');
    await page.getByText('Buyers see this name · '+target,{exact:true}).first().waitFor();
    await step(4);
    const help=page.getByRole('button',{name:'Get help with this product',exact:true});
    await help.waitFor();
    await page.getByText('Use a size guide from my shop').click();
    await page.getByRole('button',{name:'Find guides'}).click();
    await page.getByLabel('Approved guide').selectOption({index:1});
    await page.getByText('Medium: Width 25.4 cm',{exact:true}).waitFor();
    assert.ok(await fits());
    await page.getByRole('button',{name:'Save guide to this draft'}).click();
    await page.getByText('Guide saved. Check each size before you send this draft.').waitFor();
    assert.equal((await work()).answers.sizeGuide,'Medium: Width 25.4 cm');
    assert.equal((await work()).answers.brand,'HillClay');
    await page.goto(origin+'/start');
    const source=page.getByRole('listitem').filter({hasText:draft.id.slice(-8)});
    await source.getByRole('button',{name:'Use as a starting point'}).waitFor();
    assert.ok(await fits());
    await source.getByRole('button',{name:'Use as a starting point'}).click();
    await page.waitForURL(/seller\/products\/new\?draftId=/);
    const copiedId=new URL(page.url()).searchParams.get('draftId');
    assert.ok(copiedId && copiedId!==draft.id);
    const copy=await getProductWorkspace(f.db,'registered-owner',copiedId);
    assert.equal(copy.answers.sizeGuide,'Medium: Width 25.4 cm');
    assert.equal(copy.publicBrand,target);
    assert.equal(copy.answers.nameEn,undefined);
    assert.deepEqual(copy.mediaIds,[]);
    await step(2);
    await page.getByText('Buyers see this name · '+target,{exact:true}).first().waitFor();
    assert.ok(await fits());
    const setHelp=async(mode:'off'|'on')=>{
      await page.goto(origin+'/admin/control-centre');
      await page.getByRole('button',{name:'Manage Ask staff for listing help',exact:true}).click();
      await page.getByLabel('Availability').selectOption(mode);
      await page.getByLabel('Reason for change').fill('Check the team can handle new requests');
      await page.getByRole('button',{name:'Preview change',exact:true}).click();
      assert.ok(await fits());
      await page.getByRole('button',{name:'Confirm change',exact:true}).click();
      await page.getByText('Ask staff for listing help saved.',{exact:false}).waitFor();
      await page.goto(origin+'/seller');
      await step(4);
    };
    await setHelp('off');
    await page.getByText(/New requests for listing help are paused/).waitFor();
    assert.equal(await help.count(),0);
    assert.ok(await fits());
    await setHelp('on');
    await help.click();
    await page.getByRole('button',{name:'Send help request',exact:true}).click();
    await page.getByText(/Help requested\. Review hasn’t started/).waitFor();
    assert.equal((await work()).case?.state,'details_needed');
    assert.deepEqual(failures,[]);
    await page.close();
  }
});
