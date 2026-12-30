import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { reviewRewardFixture } from './helpers/review-rewards-fixture';
import { controlPanel,saveControl } from '../lib/control-centre/management';
import { reviewOffer,reviewClaimState,reviewRewardInbox } from '../lib/incentives/review-rewards';
import {reviewFundingStatus,reviewPostingReady} from '../lib/incentives/review-reward-funding';
import {reviewGallery} from '../lib/reviews/tools';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';

declare global {var reviewRewardDb:D1Database;}
registerHooks({resolve(specifier,context,next){
  const mocks:Record<string,string>={
    'cloudflare:workers':'export const env={get DB(){return globalThis.reviewRewardDb}};',
    '@/lib/auth/customer':"export class CustomerAuthorizationError extends Error {status=403};export async function requireExistingCustomerApi(){return {userId:'customer',authSubject:'customer'}};export const requireCustomerApi=requireExistingCustomerApi",
  };
  return mocks[specifier]?{url:'data:text/javascript,'+encodeURIComponent(mocks[specifier]),shortCircuit:true}:next(specifier,context);
}});

void test('Control Centre to optional review submission, pause and real points claim on phone and desktop',{timeout:120000},async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  await f.install();
  globalThis.reviewRewardDb=f.db;
  const reviews=await import('../app/api/products/[id]/reviews/route');
  const claim=await import('../app/api/account/rewards/review/route');
  const origin='https://review-points.test';
  const request=(actor:string,site=origin)=>new Request(origin+'/api/account/rewards/review',{method:'POST',headers:{origin:site,'x-hastabazaar-actor':actor,'Content-Type':'application/json'},body:'{}'});
  assert.equal((await claim.POST(request('foreign'))).status,403);
  assert.equal((await claim.POST(request('customer','https://other.test'))).status,403);
  const bundle=await build({bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'isolated-browser',setup(b){
      stubFixtureLink(b);
      stubFixtureImage(b);
      b.onResolve({filter:/^next\/navigation$/},()=>({path:'nav',namespace:'nav'}));
      b.onLoad({filter:/.*/,namespace:'nav'},()=>({contents:'export function useRouter(){return {refresh(){}}}'}));
      b.onResolve({filter:/^@\/components\/forms\/form-config-client$/},()=>({path:'config',namespace:'config'}));
      b.onLoad({filter:/.*/,namespace:'config'},()=>({contents:`export function usePublishedFormConfig(formId){return {status:'ready',canSubmit:true,config:{formId,version:1,publishedAt:1,fields:[]}}}`}));
    }}],
    stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {ReviewForm} from './components/account/review-form';
      import {ReviewPoints} from './components/account/review-points';
      import {ReviewRewardInbox} from './components/account/review-reward-inbox';
      import {ReviewGallery} from './components/commerce/review-gallery';
      const {settings,itemId,offer,reviewId,claim,inbox,gallery}=window.fixture;
      createRoot(document.body).render(<main className="mx-auto min-w-0 max-w-4xl p-4">{settings?
        <ControlCentre actor="reviewer" initial={settings} setup={window.fixture.setup}/>:gallery?<ReviewGallery gallery={gallery} path='/gallery'/>:inbox?<ReviewRewardInbox offers={inbox}/>:claim?
        <ReviewPoints actor="customer" reviewId={reviewId} claim={claim}/>:
        <ReviewForm actorId="customer" productId="cup" orderNumber={'ORDER-'+itemId} orderItemId={itemId} rewardOffer={offer}/>}</main>);`}});
  const style=await postcss([tailwind()]).process((await readFile('app/globals.css','utf8'))
    .replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);\n@source '../components';"),{from:'app/globals.css'});
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  for (const width of [360,1280]) {
    const page=await browser.newPage({viewport:{width,height:840},offline:true,serviceWorkers:'block'});
    const itemId='browser-'+width;
    f.item(itemId);
    let reviewId='';
    const errors:string[]=[];
    page.setDefaultTimeout(6500);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.isNavigationRequest()){
        const fixture={gallery:url.pathname==='/gallery'?await reviewGallery(f.db,'cup'):null,
          inbox:url.pathname==='/account/rewards'?await reviewRewardInbox(f.db,'customer'):null,
          setup:url.pathname==='/settings'?{funding:await reviewFundingStatus(f.db),rewardLedger:await reviewPostingReady(f.db)}:null,
          settings:url.pathname==='/settings'?await controlPanel(f.db):null,itemId,
          offer:await reviewOffer(f.db,'customer',itemId),reviewId,claim:reviewId?await reviewClaimState(f.db,'customer',reviewId):null};
        return route.fulfill({contentType:'text/html',body:'<!doctype html><style>'+style.css+'</style><body><script>window.fixture='+
          JSON.stringify(fixture)+'</script><script src="/fixture.js"></script></body>'});
      }
      if(url.pathname.startsWith('/api/review-photos/'))return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO8iMyYAAAAASUVORK5CYII=', 'base64')});
      if (url.pathname==='/fixture.js') return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
      if (url.pathname==='/api/admin/control-centre'){
        assert.equal(req.headers()['x-hastabazaar-actor'],'reviewer');
        const {password,expectsReview,...input}=req.postDataJSON();
        if (input.rule.mode==='on') assert.equal(password,'fixture proof');
        await saveControl(f.db,'reviewer',input,Date.now(),[],expectsReview);
        return route.fulfill({json:await controlPanel(f.db)});
      }
      if (!url.pathname.startsWith('/api/')) return route.abort();
      const bytes=req.postDataBuffer();
      const request=new Request(url,{method:req.method(),headers:req.headers(),body:bytes?new Uint8Array(bytes).buffer:undefined});
      const response=url.pathname==='/api/products/cup/reviews'?await reviews.POST(request,{params:Promise.resolve({id:'cup'})}):await claim.POST(request);
      if (url.pathname==='/api/products/cup/reviews' && response.ok) reviewId=(await response.clone().json() as {id:string}).id;
      if (!response.ok) errors.push(url.pathname+' '+response.status+' '+await response.clone().text());
      return route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    const check=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    const nepal=(ms:number)=>new Date(ms+20700000).toISOString().slice(0,16);
    const change=async(mode:'on'|'paused')=>{
      await page.goto(origin+'/settings');
      await button('Manage Points for verified reviews').click();
      await page.getByLabel('Availability').selectOption(mode);
      if (mode==='on') {
        await page.getByLabel('Points for one review').fill('50');
        await page.getByLabel('Total points per Nepal day').fill('200');
        await page.getByLabel('Total points for the offer').fill('400');
        await page.getByLabel('Start earning points',{exact:false}).fill(nepal(f.rule.reviewStartsAt));
        await page.getByLabel('Stop earning points',{exact:false}).fill(nepal(f.rule.reviewEndsAt));
      }
      await page.getByLabel('Reason for change').fill('Test fair points for every star rating');
      if(mode==='on'){
        await page.getByLabel('Total points for the offer').fill('10001');
        await button('Preview change').click();
        await page.getByText(/Keep both limits within the loyalty budget/).waitFor();
        assert.equal(await page.getByLabel('Your password').count(),0);
        assert.equal(await button('Confirm change').isDisabled(),true);
        await check();
        await button('Back').click();
        await page.getByLabel('Total points for the offer').fill('400');
      }
      await button('Preview change').click();
      await check();
      const proof=page.getByLabel('Your password');
      if (await proof.count()) await proof.fill('fixture proof');
      await button('Confirm change').click();
      await page.getByText(/Points for verified reviews saved/).waitFor();
    };
    if (width===360) await change('on');
    await page.goto(origin+'/review');
    const consent=page.getByRole('checkbox',{name:/like to claim 50 points/i});
    await consent.waitFor();
    assert.equal(await consent.isChecked(),false);
    assert.equal(await page.locator('[name=rating]:checked').count(),0);
    await consent.check();
    await page.locator('[name=rating]').nth(width===360?0:4).focus();
    await page.keyboard.press('Space');
    await check();
    await button('Submit review').click();
    await page.getByText(/Thank you/).first().waitFor();
    assert.ok(reviewId);
    await page.goto(origin+'/account/rewards');
    await page.getByText(/Waiting for a review check/).waitFor();
    await check();
    // Synthetic photo metadata only. The offer comes from the actual submission.
    f.sqlite.prepare("INSERT INTO review_photos(id,review_id,object_key,mime_type,size_bytes,sort_order,created_at) VALUES (?,?,?,'image/png',68,0,?)")
      .run(itemId,reviewId,'private/review-photos/'+itemId,Date.now());
    await f.decide(reviewId);
    await change('paused');
    await page.goto(origin+'/gallery');
    await page.getByText(/A gift marks a review/).waitFor();
    await button('Open buyer photo 1, points offered').click();
    await page.getByText(/Every rating had the same offer/).waitFor();
    await check();
    await button('Close').click();
    await page.goto(origin+'/rate');
    await page.getByText(/Points are paused/).waitFor();
    assert.equal(await button('Claim 50 points').count(),0);
    await change('on');
    await page.goto(origin+'/account/rewards');
    await page.getByRole('link',{name:'Check this claim'}).click();
    assert.ok(page.url().endsWith('/account/reviews/ORDER-'+itemId+'#review-points-'+reviewId));
    await button('Claim 50 points').click();
    await page.getByText('You earned 50 points for this review.').waitFor();
    await check();
    assert.deepEqual(errors,[]);
    await page.close();
  }
  assert.equal(f.sqlite.prepare("SELECT balance_points n FROM loyalty_accounts WHERE user_id='customer'").get()?.n,100);
});
