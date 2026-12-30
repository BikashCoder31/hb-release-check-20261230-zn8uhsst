import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import tailwind from '@tailwindcss/postcss';
import postcss from 'postcss';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { productPublicationDraftFixture } from './helpers/product-publication-fixture';
import { showControl } from '../lib/control-centre/access';
import { controlPanel,saveControl } from '../lib/control-centre/management';
import { privateDraftList } from '../lib/products/draft-shelf';
import { listSellerIntakeStarter } from '../lib/products/intake-starter';
import { getProductWorkspace, saveProductWorkspace } from '../lib/products/intake-workspace';

declare global { var draftShelfDb:D1Database }
registerHooks({resolve(specifier,context,next){
  const source = specifier==='cloudflare:workers'?'export const env={get DB(){return globalThis.draftShelfDb}}'
    : specifier==='@/lib/auth/seller-center'?`export class SellerCenterAuthorizationError extends Error {}
      export async function requireSellerCenterApi(){return {userId:'registered-owner',sellerId:'registered'}}`:null;
  return source ? {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true}:next(specifier,context);
}});

void test('Super Admin sets recovery days and sellers restore one draft from Recently removed or Older drafts without touching a second copy',{timeout:120000}, async t=>{
  const api = await import('../app/api/seller/product-intakes/workspace/route');
  const f=await productPublicationDraftFixture();
  t.after(()=>f.dispose());
  globalThis.draftShelfDb=f.db;
  const actor=f.ctx.actorId, seller='registered', id=f.attached.id;
  const other=await saveProductWorkspace(f.db,{...f.ctx,requestId:'same-name-draft-second',now:f.now+4},{
    ...f.input,draftId:null,mediaIds:[],offers:{axes:[],offers:[]},
  });
  const source=await build({bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'isolated-seller',setup(b){stubFixtureImage(b);stubFixtureLink(b);}}],
    stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {PrivateProductDrafts} from './components/seller/private-product-drafts';
      import {ProductIntakeStart} from './components/seller/product-intake-start';
      import {ControlCentre} from './components/admin/control-centre';
      const {start,settings,props} = window.fixture;
      createRoot(document.querySelector('main')).render(settings ? <ControlCentre {...props}/> : start ? <ProductIntakeStart {...props} /> : <PrivateProductDrafts {...props}/>);
    `}});
  const styles=await postcss([tailwind()]).process((await readFile('app/globals.css','utf8'))
    .replace("@import 'tailwindcss';","@import 'tailwindcss' source(none);\n@source '../components';"),{from:'app/globals.css'});
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  t.after(()=>browser.close());
  const origin='http://localhost:3018', endpoint=origin+'/api/seller/product-intakes/workspace';
  const dir=process.env.HB_PRODUCT_SCREENSHOTS;
  if(dir)await mkdir(dir,{recursive:true});
  for(const width of [390,820,1440]){
    const recoveryDays=width===390?7:width===820?1:15;
    let asOf:number|undefined;
    const page=await browser.newPage({viewport:{width,height:880},offline:true,serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const errors:string[]=[];
    page.on('pageerror',e=>errors.push(e.message));
    const requests:string[]=[];
    await page.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/api/admin/control-centre'&&req.method()==='POST'){
        assert.equal(req.headers()['x-hastabazaar-actor'],'reviewer');
        await saveControl(f.db,'reviewer',req.postDataJSON());
        return route.fulfill({json:await controlPanel(f.db)});
      }
      if(req.url()===endpoint && req.method()==='POST'){
        if(req.postDataJSON().action==='put_aside')assert.equal(req.postDataJSON().expectedRecoveryDays,recoveryDays);
        requests.push(req.postDataJSON().action);
        const response=await api.POST(new Request(endpoint,{method:'POST',headers:{origin,'Content-Type':'application/json',
          'X-Hastabazaar-Actor':req.headers()['x-hastabazaar-actor']},body:req.postData()}));
        return route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
      }
      if(req.resourceType()!=='document')return route.abort();
      if(url.searchParams.has('draftId'))return route.fulfill({contentType:'text/html',body:'Opening saved draft'});
      const view=url.searchParams.get('view'), start=url.pathname.endsWith('/new'),settings=url.pathname==='/admin/control-centre';
      const props=settings?{actor:'reviewer',initial:await controlPanel(f.db)}:start ? {actorId:actor,...await listSellerIntakeStarter(f.db,actor,seller)} :
        {...await privateDraftList(f.db,actor,seller,view==='older'||view==='removed'?view:'drafts',asOf),
          templates:view==='drafts' && await showControl(f.db,'listingTemplates',seller)};
      await route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+
        styles.css+'</style><main style="padding:18px;max-width:950px;margin:auto"></main><script>window.fixture='+
        JSON.stringify({props,start,settings})+';'+source.outputFiles[0].text+'</script>'});
    });
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    const link=(name:string)=>page.getByRole('link',{name,exact:true});
    const target=page.getByRole('listitem').filter({hasText:'Draft '+id.slice(-8)});
    const capture=async(name:string)=>{
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(dir)await page.screenshot({path:dir+'/draft-'+name+'-'+width+'.png',fullPage:true,animations:'disabled'});
    };
    const setTemplates=async(mode:'paused'|'on')=>{
      await page.goto(origin+'/admin/control-centre');
      await button('Manage Start with an existing listing').click();
      await page.getByLabel('Availability').selectOption(mode);
      await page.getByLabel('Reason for change').fill('Check whether sellers can start a copy');
      await button('Preview change').click();
      await button('Confirm change').click();
      await page.getByText(/Start with an existing listing saved/).waitFor();
      await page.goto(origin+'/seller/products/new');
      await link('Manage drafts').waitFor();
      assert.equal(await button('Use as a starting point').count(),mode==='paused'?0:2);
      assert.equal(await page.getByRole('link',{name:/^Continue:/}).count(),2);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    };
    await setTemplates('paused');
    const paused=await api.POST(new Request(endpoint,{method:'POST',headers:{origin,'Content-Type':'application/json',
      'X-Hastabazaar-Actor':actor},body:JSON.stringify({action:'copyDraft',draftId:id,requestId:'stale-disabled-'+width,
        expectedRevision:String((await getProductWorkspace(f.db,actor,id)).revision)})}));
    assert.equal(paused.status,409);
    assert.match(await paused.text(),/paused/);
    await setTemplates('on');
    await page.goto(origin+'/admin/control-centre');
    await button('Manage Remove private drafts').click();
    await page.getByLabel('Days to show recently removed drafts').fill(String(recoveryDays));
    await page.getByLabel('Reason for change').fill('Try another recovery window');
    await button('Preview change').click();
    await page.getByText('Recently removed for '+recoveryDays+(recoveryDays===1?' day':' days'),{exact:true}).waitFor();
    await button('Confirm change').click();
    await page.getByText(/Remove private drafts saved/).waitFor();
    await page.goto(origin+'/seller/products/new');
    await link('Manage drafts').click();
    await target.waitFor();
    assert.equal(await button('Remove draft').count(),2);
    assert.equal(await button('Use as a starting point').count(),2);
    assert.match(await target.innerText(),/1 file attached/);
    assert.equal(await page.getByText('No files attached',{exact:true}).count(),1);
    await target.getByRole('button',{name:'Remove draft'}).click();
    await capture('confirm');
    await button('Cancel').click();
    assert.deepEqual(requests,[]);
    await target.getByRole('button',{name:'Remove draft'}).click();
    assert.match(await target.innerText(),new RegExp('Recently removed for '+recoveryDays+' day'));
    await button('Move to Recently removed').click();
    await page.waitForURL('**/intakes?view=drafts&moved=1');
    await button('Remove draft').waitFor();
    assert.equal(await target.count(),0);
    const items=await (await api.GET(new Request(endpoint))).json() as {drafts:{id:string}[]};
    assert.deepEqual(items.drafts.map(d=>d.id),[other.id]);
    assert.equal((await api.GET(new Request(endpoint+'?draftId='+id))).status,409);
    await link('Back to Add product').click();
    await link('Older drafts').waitFor();
    const unfinished=page.getByRole('region',{name:'Unfinished drafts'});
    assert.equal(await unfinished.getByRole('listitem').count(),1);
    assert.ok((await unfinished.innerText()).includes(other.id.slice(-8)));
    await link('Recently removed').click();
    await button('Restore draft').waitFor();
    assert.equal(await target.count(),1);
    assert.equal(await button('Use as a starting point').count(),0);
    assert.match(await target.innerText(),new RegExp(recoveryDays+' days? left in this list'));
    assert.match(await target.innerText(),/Removed .+Nepal time/);
    await capture('removed');
    if(width===820){
      asOf=Date.now()+recoveryDays*86_400_000;
      await page.reload();
      await page.getByText('No drafts were removed recently.').waitFor();
      assert.equal(await target.count(),0);
      await link('Older drafts').click();
      await button('Restore draft').waitFor();
      await capture('older');
      assert.equal(await target.count(),1);
    }
    await button('Restore draft').click();
    await button('Restore and open').click();
    await page.waitForURL('**/new?draftId='+id);
    assert.deepEqual(requests,['put_aside','restore']);
    assert.equal((await api.GET(new Request(endpoint+'?draftId='+id))).status,200);
    assert.deepEqual((await getProductWorkspace(f.db,actor,id)).mediaIds,['photo']);
    assert.equal((await getProductWorkspace(f.db,actor,other.id)).revision,other.revision);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
