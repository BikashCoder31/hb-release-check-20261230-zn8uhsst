import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import postcss from 'postcss';
import { chromium } from 'playwright';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { activatedLiveMakerFixture } from './helpers/activated-live-maker-fixture';
import { completeVersionFixture } from './helpers/complete-version-fixture';
import { sellerAccountMenu, type SellerMenu } from '../lib/sellers/account-menu';
import { saveShopHoliday } from '../lib/sellers/holiday-mode';
import { ACTOR_INTENT_HEADER } from '../lib/http/actor-intent';

void test('Seller account shortcuts close on navigation, follow the two seller routes and recover from an outage', {timeout:90000}, async t => {
  const maker = await activatedLiveMakerFixture('seller-menu',true);
  t.after(() => maker.dispose());
  const registered = await completeVersionFixture(Date.now());
  t.after(() => registered.dispose());
  const owner = {sellerId:maker.sellerId,userId:maker.ownerId,authSubject:maker.ownerId,status:'under_review',approvedSeller:false};
  const active = await sellerAccountMenu(maker.db,owner);
  assert.ok(active);
  assert.equal(active.edit,'profile');
  assert.equal(active.view,'public');
  assert.equal(active.status,'Shop open');
  assert.equal(active.bankHint,'Add before payout');
  await saveShopHoliday(maker.db,owner,{sellerId:maker.sellerId,revision:null,paused:true});
  const holiday = await sellerAccountMenu(maker.db,owner);
  assert.equal(holiday?.status,'Holiday mode');
  const shop = await sellerAccountMenu(registered.db,{sellerId:'registered',userId:registered.roles.registered,
    authSubject:registered.roles.registered,status:'approved',approvedSeller:true});
  assert.ok(shop);
  const bundle = await build({
    stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
      import {createRoot} from 'react-dom/client';
      import {SellerNavigationView} from './components/seller/seller-navigation';
      import {Bell} from 'lucide-react';
      const data = window.navigation;
      createRoot(document.querySelector('#app')).render(
        <div className="seller-shell">
          <SellerNavigationView {...data} mode="toolbar" pathname="/seller" signOut="/logout" hasSecurityWorkspaceRole={data.canReplyToReviews}
            tradingName="Creation Bajar" notifications={<button className="grid size-11 shrink-0 place-items-center" aria-label="Notifications"><Bell className="size-5"/></button>}/>
          <main className="p-6"><h1 className="font-heading text-3xl">Good morning, Creation Bajar</h1></main>
        </div>);
      // Intercept the destination without remounting the header.
      document.addEventListener('click', e => {
        const link=e.target.closest('a');
        if(link){e.preventDefault(); document.querySelector('main').dataset.destination=link.pathname+link.hash}
      });`},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'seller-menu',setup(b){
      stubFixtureLink(b);
      b.onResolve({filter:/^next\/navigation$/},()=>({path:'nav',namespace:'nav'}));
      b.onLoad({filter:/.*/,namespace:'nav'},()=>({contents:'export const usePathname=()=>location.pathname'}));
    }}],
  });
  const css = (await postcss([tailwind()]).process((await readFile('app/globals.css','utf8'))
    .replace("@import 'tailwindcss';","@import 'tailwindcss' source(none);\n@source '../components';"),
    {from:'app/globals.css'})).css;
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const origin='https://seller-menu.test';
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce'});
  page.setDefaultTimeout(4500);
  const errors:string[]=[];
  page.on('pageerror', e=>errors.push(e.message));
  let menu:SellerMenu|null=active, status=200, requests=0, signOuts=0;
  let props={menuOwner:maker.ownerId,sellerId:maker.sellerId,canReplyToReviews:false,publicShopHref:'/makers/'+maker.sellerId};
  await page.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/seller/account-menu') {
      requests++;
      if(request.method()!=='GET'||request.headers()[ACTOR_INTENT_HEADER.toLowerCase()]!==props.menuOwner||
        request.headers()['x-hastabazaar-shop']!==props.sellerId)errors.push('unexpected owner or method');
      return route.fulfill({status,json:{menu}});
    }
    if(url.pathname==='/logout'&&request.method()==='POST') {
      signOuts++;
      return route.fulfill({contentType:'text/html',body:'Signed out'});
    }
    if(url.pathname==='/seller')return route.fulfill({contentType:'text/html',body:`<!doctype html>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <link rel="stylesheet" href="/style.css"><div id="app"></div>
      <script>window.navigation=${JSON.stringify(props)}</script><script src="/script.js"></script>`});
    if(url.pathname==='/script.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
    if(url.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:css});
    if(['/components/admin/fonts/fraunces.woff2','/components/admin/fonts/instrument-sans.woff2'].includes(url.pathname))
      return route.fulfill({contentType:'font/woff2',body:await readFile(url.pathname.slice(1))});
    return route.abort();
  });
  const trigger=page.getByRole('button',{name:'Seller account menu',exact:true});
  const dialog=page.getByRole('dialog',{name:'Seller account menu'});
  const link=(name:string)=>dialog.getByRole('link',{name:new RegExp('^'+name)});
  const open=async()=>{
    await trigger.click();
    await dialog.waitFor();
    await dialog.getByText('Checking your shop…').waitFor({state:'hidden'});
  };
  const closed=async()=>{
    await dialog.waitFor({state:'hidden'});
    await page.locator('.studio-account-trigger[aria-expanded="false"]').waitFor();
  };
  await page.goto(origin+'/seller');
  await trigger.waitFor();
  assert.equal(requests,0,'no extra account read on normal page load');
  for(const width of [1440,390,320,768,1024]){
    await page.setViewportSize({width,height:width===320?510:844});
    await open();
    await dialog.getByText('Shop open').waitFor();
    assert.equal(await link('View my shop').getAttribute('href'),'/makers/'+maker.sellerId);
    assert.equal(await link('Edit shop profile').getAttribute('href'),'/seller/profile#edit-shop-profile');
    assert.equal(await link('Account security').getAttribute('href'),'/account/security');
    assert.equal(await link('Documents').getAttribute('href'),'/seller/registration');
    assert.equal(await link('Help').getAttribute('href'),'/contact-us?topic=seller-support#contact-form-heading');
    assert.equal(await link('Switch to shopping').getAttribute('href'),'/account');
    assert.equal(await link('Browse products').getAttribute('href'),'/shop');
    assert.equal(await link('Admin').count(),0);
    await dialog.getByRole('link',{name:'Bank details, Add before payout',exact:true}).waitFor();
    assert.equal(await trigger.getAttribute('aria-controls'),await dialog.getAttribute('id'));
    const fits=await dialog.evaluate(node=>{
      const b=node.getBoundingClientRect(),scroll=node.querySelector('.studio-account-scroll')!,footer=node.querySelector('form')!;
      return document.documentElement.scrollWidth<=innerWidth && b.left>=0 && b.top>=0 && b.right<=innerWidth &&
        b.bottom<=innerHeight && scroll.scrollWidth<=scroll.clientWidth && footer.getBoundingClientRect().bottom<=innerHeight &&
        (innerWidth<1024? Math.abs(b.bottom-innerHeight)<1 : Math.abs(innerWidth-b.right-28)<1);
    });
    assert.ok(fits,'menu fits at '+width);
    if(process.env.HB_SELLER_MENU_SHOTS && [1440,390,320].includes(width)){
      await page.mouse.move(0,0);
      await page.screenshot({path:process.env.HB_SELLER_MENU_SHOTS+'/seller-'+width+'.png',
        clip:width===1440?{x:995,y:0,width:445,height:716}:undefined});
    }
    await link('Bank details').click();
    await closed();
    assert.equal(await page.locator('main').getAttribute('data-destination'),'/seller/finance#bank-details');
    await open();
    await page.keyboard.press('End');
    assert.equal(await dialog.locator('button:focus').innerText(),'Sign out');
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await trigger.evaluate(el=>el===document.activeElement),true);
    await open();
    if(width<1024)await dialog.getByRole('button',{name:'Close account menu'}).click();
    else await page.mouse.click(8,8);
    await closed();
    await open();
    await page.evaluate(()=>window.dispatchEvent(new PopStateEvent('popstate')));
    await closed();
  }
  await page.setViewportSize({width:390,height:800});
  menu=holiday;
  await open();
  await dialog.getByText('Holiday mode').waitFor();
  await page.keyboard.press('Escape');
  await closed();
  props={menuOwner:registered.roles.registered,sellerId:'registered',publicShopHref:'/makers/registered',canReplyToReviews:true};
  menu={...shop,staff:'Admin dashboard',fixes:1};
  await page.reload();
  await open();
  assert.equal(await link('Admin dashboard').getAttribute('href'),'/admin');
  assert.equal(await link('Account security').getAttribute('href'),'/security?return_to=%2Fseller');
  await dialog.getByText('1 to fix').waitFor();
  await link('Edit shop profile').click();
  await closed();
  status=503;
  await open();
  await dialog.getByRole('button',{name:'Try again'}).waitFor();
  assert.equal(await link('Admin dashboard').count(),0);
  menu={...shop,edit:'finish',view:'preview',status:'Finish setup'};
  status=200;
  await dialog.getByRole('button',{name:'Try again'}).click();
  assert.equal(await link('Preview shop').getAttribute('href'),'/seller/profile#shop-preview');
  assert.equal(await link('Finish registration').getAttribute('href'),'/seller/registration#seller-registration-details');
  await page.keyboard.press('Escape');
  await closed();
  menu=null;
  await open();
  await dialog.getByText(/The menu changed/).waitFor();
  assert.equal(await link('Bank details').count(),0);
  await page.keyboard.press('Escape');
  await closed();
  status=409;
  await open();
  await dialog.getByText(/Your account changed/).waitFor();
  assert.equal(await dialog.locator('a[href="/admin"],a[href^="/seller/finance"]').count(),0);
  assert.equal(signOuts,0);
  await dialog.getByRole('button',{name:'Sign out'}).click();
  await page.waitForURL(origin+'/logout');
  assert.equal(signOuts,1);
  assert.deepEqual(errors,[]);
});
