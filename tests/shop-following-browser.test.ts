import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { chromium } from 'playwright';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { followedShops } from '../lib/sellers/shop-following';
import { publishedOfferFixture } from './helpers/public-offer-fixture';
import { stubFixtureLink } from './helpers/browser-fixture-link';

declare global {var followsDb:D1Database;var followsActor:string|null;}
registerHooks({resolve(specifier,context,next){
  const mocks:Record<string,string>={
    'cloudflare:workers':'export const env={get DB(){return globalThis.followsDb}};',
    '@/app/auth':"export const getAuthenticatedUser=async()=>globalThis.followsActor?{userId:globalThis.followsActor}:null;export const requireAuthenticatedUser=getAuthenticatedUser;export const signInPath=p=>'/login?return_to='+encodeURIComponent(p)",
    'next/navigation':"export const redirect=()=>{throw new Error('Unexpected redirect')}",
  };
  return mocks[specifier]?{url:'data:text/javascript,'+encodeURIComponent(mocks[specifier]),shortCircuit:true}:next(specifier,context);
}});

void test('guest, account switch, follow, private feed, unfollow and QR sharing on phone and desktop',async t=>{
  const f=await publishedOfferFixture();
  t.after(()=>f.dispose());
  globalThis.followsDb=f.db;
  globalThis.followsActor=null;
  const api=await import('../app/api/account/following/route');
  const share=await import('../app/api/makers/share/route');
  const origin='https://follow.test';
  const post=(actor:string,site=origin)=>api.POST(new Request(origin+'/api/account/following',{method:'POST',
    headers:{origin:site,'x-hastabazaar-actor':actor,'content-type':'application/json'},
    body:JSON.stringify({requestId:'direct-request',following:true,revision:null,shopId:'registered'})}));
  assert.equal((await post('customer')).status,401);
  globalThis.followsActor='customer';
  assert.equal((await post('foreign')).status,403);
  assert.equal((await post('customer','https://elsewhere.test')).status,403);
  assert.equal((await post('')).status,403);
  assert.deepEqual((await followedShops(f.db,'customer')).rows,[]);
  const sharing=async(mode:'on'|'paused')=>{
    const key='shopSharing',{setting}=await readControl(f.db,key);
    await saveControl(f.db,'reviewer',{key,rule:{mode,shops:[],checks:[]},reason:'Check the public share button',revision:setting.revision,starts:null,currentStart:null});
  };
  const styles=await postcss([tailwind()]).process((await readFile('app/globals.css','utf8'))
    .replace("@import 'tailwindcss';","@import 'tailwindcss' source(none);\n@source '../components';"),{from:'app/globals.css'});
  const bundle=await build({bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'fixture',setup:stubFixtureLink}],
    stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ShopActions} from './components/catalog/shop-actions';
      import {SavedShop} from './components/account/followed-shop';
      createRoot(document.body).render(<main className="p-4">{window.feed?window.feed.rows.map(row=>
        <SavedShop key={row.shopId} actor="customer" shop={row}/>):<ShopActions shopId="registered" follow share/>}</main>);
    `}});
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const failures:string[]=[];
  for(const width of [320,1280]){
    const page=await browser.newPage({viewport:{width,height:840},offline:true,serviceWorkers:'block'});
    page.setDefaultTimeout(7000);
    page.on('pageerror',error=>failures.push(error.message));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.isNavigationRequest()){
        const feed=url.pathname==='/account/following'?await followedShops(f.db,'customer'):null;
        return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><style>'+styles.css+'</style><body><script>window.feed='+JSON.stringify(feed)+'</script><script src="/fixture.js"></script></body>'});
      }
      if(url.pathname==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
      if(!url.pathname.startsWith('/api/'))return route.abort();
      const input=new Request(url,{method:req.method(),headers:req.headers(),body:req.postData()??undefined});
      const response=url.pathname==='/api/makers/share'?await share.GET(input):
        req.method()==='GET'?await api.GET(input):await api.POST(input);
      assert.match(response.headers.get('cache-control')??'',/no-store/);
      return route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
    });
    const shop=origin+'/makers/registered?tracking=private';
    globalThis.followsActor=null;
    await page.goto(shop);
    await page.getByRole('link',{name:'Sign in to follow'}).waitFor();
    globalThis.followsActor='customer';
    await page.reload();
    await page.getByRole('button',{name:'Follow shop',exact:true}).click();
    const list=page.getByRole('link',{name:'Following · See saved shops'});
    await list.waitFor();
    await page.getByRole('button',{name:'Share shop'}).click();
    const link=page.getByLabel('Public shop link');
    await link.waitFor();
    assert.equal(await link.inputValue(),'https://hastabazaar.com/makers/registered');
    await page.waitForFunction(()=>document.querySelector('canvas')?.width===216);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await sharing('paused');
    await page.getByRole('button',{name:'Copy link'}).click();
    await page.getByText(/Sharing is unavailable/).waitFor();
    assert.equal(await link.isVisible(),false);
    await sharing('on');
    await list.click();
    await page.getByRole('button',{name:'Unfollow shop'}).click();
    await page.getByText(/Shop removed/).waitFor();
    assert.deepEqual((await followedShops(f.db,'customer')).rows,[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.close();
  }
  assert.deepEqual(failures,[]);
});
