import assert from 'node:assert/strict';
import test from 'node:test';
import sharpImport from 'sharp';
import type { SharpConstructor } from '../node_modules/sharp/dist/index.d.mts';
import { readProductPreview } from '../app/admin/products/preview/[id]/preview-data';
import { readControl, showControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { getPublishedProductBySlug, getProductMediaObject } from '../lib/db/repositories/products';
import { uploadProductIntakeMedia } from '../lib/products/intake-media';
import { getProductWorkspace, saveProductWorkspace, submitProductIntake } from '../lib/products/intake-workspace';
import { getProductPublicationReview, rebaseProductWorkspace, reviewProductPublication } from '../lib/products/publication';
import { compileProductPublication } from '../lib/products/publication-contract';
import { copySellerIntakeProduct } from '../lib/products/intake-starter';
import { copyApprovedSizeGuide, sellerSizeGuides } from '../lib/products/size-guide-library';
import { isSizeChart } from '../lib/products/size-chart';
import { sellerProductPreview } from '../lib/products/seller-product-preview';
import { publicationCategory, publicationSnapshot, productPublicationDraftFixture } from './helpers/product-publication-fixture';
import { readyRegisteredSeller } from './helpers/ready-registered-seller';

const sharp = sharpImport as SharpConstructor;
const chart = 'sizechart_fixture';
void test('a chart cannot be the only cover, an offer image, a video or a second chart', () => {
  const original=publicationSnapshot();
  const media=['photo',chart,'sizechart_two'].map(id=>({id,mimeType:'image/png',state:'ready'}));
  const compile=(mediaIds:string[],files=media)=>compileProductPublication({
    snapshot:{...original,mediaIds},category:publicationCategory,media:files,confirmedEligibility:[],
  });
  assert.throws(()=>compile([chart]),/cover/i);
  assert.throws(()=>compile(['photo',chart,'sizechart_two']),/one size chart/i);
  assert.throws(()=>compile(['photo',chart],[media[0],{...media[1],mimeType:'video/mp4'}]),/image/i);
  original.offers.offers[0].mediaId=chart;
  assert.throws(()=>compile(['photo',chart]),/product photo/i);
});

void test('a private size chart is reviewed separately, follows shop settings and leaves old purchases and saved text intact',async t=>{
  const f=await productPublicationDraftFixture('',Date.now()-60_000,true);
  t.after(()=>f.dispose());
  assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row=>row.file===''));
  await readyRegisteredSeller(f,true);
  const db=f.db;
  const legacy=()=>f.sqlite.prepare("SELECT * FROM orders WHERE id='legacy-order'").get();
  const order=legacy();
  assert.ok(order);
  const policy=async(mode:'paused'|'selected'|'on',shops:string[]=[])=>{
    const key='sizeChartImages', {setting}=await readControl(db,key);
    return saveControl(db,'reviewer',{key,rule:{mode,shops,checks:[]},reason:'Test chart settings',revision:setting.revision,starts:null,currentStart:null});
  };
  const stored=new Map<string,{size:number;bytes:ArrayBuffer;customMetadata:Record<string,string>}>();
  const bucket={
    async get(key:string){const entry=stored.get(key);return entry?{...entry,arrayBuffer:async()=>entry.bytes}:null;},
    async head(key:string){return stored.get(key)??null;},
    async put(key:string,bytes:ArrayBuffer,metadata:{customMetadata:Record<string,string>}) {
      stored.set(key,{bytes,size:bytes.byteLength,customMetadata:metadata.customMetadata});
    },
  } as unknown as R2Bucket;
  const file=new File([new Uint8Array(await sharp({create:{width:90,height:72,channels:3,background:'#f5eee0'}}).png().toBuffer())],'chart.png',{type:'image/png'});
  const upload={draftId:f.attached.id,file,sizeChart:true};
  const ctx={...f.ctx,requestId:'chart-upload'};
  await policy('selected',['maker']);
  await assert.rejects(uploadProductIntakeMedia(db,bucket,ctx,upload),/off for this shop/);
  assert.equal(stored.size,0);
  await policy('selected',['registered']);
  const saved=await uploadProductIntakeMedia(db,bucket,ctx,upload);
  assert.ok(isSizeChart(saved.id));
  assert.deepEqual(await uploadProductIntakeMedia(db,bucket,ctx,upload),saved);
  await assert.rejects(uploadProductIntakeMedia(db,bucket,ctx,{...upload,sizeChart:false}),/different file/);
  const edit={...f.ctx,requestId:'chart-attach',expectedRevision:String(f.attached.revision)};
  const input={...f.input,mediaIds:[saved.id,'photo'],answers:{...f.input.answers,sizeGuide:'Height 8 cm',dimensions:'Width 6 cm'}};
  await policy('paused');
  await assert.rejects(saveProductWorkspace(db,edit,input),/off for this shop/);
  await policy('on');
  const before=await readControl(db,'sizeChartImages');
  f.setBeforeBatch(()=>void f.sqlite.prepare('UPDATE marketplace_settings SET value=? WHERE "key"=?').run(
    JSON.stringify({...before.setting,revision:'changed',rule:{mode:'paused',shops:[],checks:[]}}),'control:sizeChartImages'));
  await assert.rejects(saveProductWorkspace(db,edit,input));
  assert.deepEqual((await getProductWorkspace(db,f.ctx.actorId,f.attached.id)).mediaIds,['photo']);
  await policy('on');
  const attached=await saveProductWorkspace(db,edit,input);
  const workspace=await getProductWorkspace(db,f.ctx.actorId,attached.id);
  assert.deepEqual(workspace.mediaIds,['photo',saved.id]);
  const sellerPreview=async()=>sellerProductPreview(workspace,{id:attached.id,sellerId:'registered',tradingName:'Fictional',categoryName:'Cups',
    launchPricing:false,uploads:workspace.uploads,sizeChartImages:await showControl(db,'sizeChartImages','registered')});
  const draftPreview=()=>readProductPreview(db,'registered-owner',attached.id,'draft');
  const preview=await sellerPreview();
  assert.deepEqual(preview.product.media.map(row=>row.id),['photo']);
  assert.equal(preview.product.sizeChartSrc,'/api/seller/product-intakes/media/'+saved.id);
  assert.equal((await draftPreview())?.chartId,saved.id);
  await policy('selected',['maker']);
  const excluded=await draftPreview();
  assert.ok(excluded);
  assert.equal(excluded.chartId,undefined);
  assert.equal(excluded.product.offerSet?.details?.sizeGuide,'Height 8 cm');
  assert.equal((await sellerPreview()).product.sizeChartSrc,undefined);
  const sendCtx={...f.ctx,requestId:'chart-send',expectedRevision:String(attached.revision)};
  const request={draftId:attached.id,versionId:attached.versionId,intent:'review' as const,note:''};
  await policy('paused');
  await assert.rejects(submitProductIntake(db,sendCtx,request),/off for this shop/);
  await policy('on');
  const sent=await submitProductIntake(db,sendCtx,request);
  const review=await getProductPublicationReview(db,'reviewer',sent.caseId);
  assert.ok(review.uploads.some(file=>file.id===saved.id));
  assert.equal(await getProductMediaObject(db,saved.id),null);
  const reviewer={actorId:'reviewer',requestId:'chart-publish',expectedRevision:String(review.revision),now:f.now+4};
  const publish={caseId:sent.caseId,versionId:review.candidate.versionId,expectedCaseRevision:String(sent.revision),action:'approve_and_publish' as const,
    reason:'Reviewed this exact cup and its matching chart.',checks:{sameItem:true as const,accurateCover:true as const,eligibilityEvidence:[]}};
  await policy('paused');
  const staffPreview=await readProductPreview(db,'reviewer',sent.caseId,'publication');
  assert.ok(staffPreview);
  assert.equal(staffPreview.chartId,undefined);
  assert.deepEqual(staffPreview.product.media.map(row=>row.id),['photo']);
  assert.ok((await getProductPublicationReview(db,'reviewer',sent.caseId)).uploads.some(file=>file.id===saved.id));
  await assert.rejects(reviewProductPublication(db,reviewer,publish),/off for this shop/);
  await policy('on');
  assert.equal((await readProductPreview(db,'reviewer',sent.caseId,'publication'))?.chartId,saved.id);
  const result=await reviewProductPublication(db,reviewer,publish);
  const slug=String(f.sqlite.prepare('SELECT slug FROM products WHERE id=?').get(review.productId)?.slug);
  const page=await getPublishedProductBySlug(db,slug);
  assert.deepEqual(page?.media.map(row=>row.id),['photo']);
  assert.equal(page?.sizeChartSrc,'/api/product-media/'+saved.id);
  assert.equal((await getProductMediaObject(db,saved.id))?.productStatus,'published');
  await policy('paused');
  assert.deepEqual(await reviewProductPublication(db,reviewer,publish),result);
  const hidden=await getPublishedProductBySlug(db,slug);
  assert.equal(hidden?.sizeChartSrc,undefined);
  assert.equal(hidden?.offerSet?.details?.sizeGuide,'Height 8 cm');
  assert.equal((await getProductMediaObject(db,saved.id))?.productStatus,'archived');
  assert.equal((await getProductMediaObject(db,'photo'))?.productStatus,'published');
  assert.deepEqual(legacy(),order);
  const copy=await copySellerIntakeProduct(db,{...f.ctx,requestId:'copy-chart'},'registered',review.productId);
  const reused=await getProductWorkspace(db,f.ctx.actorId,copy.id);
  assert.equal(reused.answers.sizeGuide,'Height 8 cm');
  assert.equal(reused.answers.dimensions,'Width 6 cm');
  assert.deepEqual(reused.mediaIds,[]);
  const source=(await sellerSizeGuides(db,f.ctx.actorId,'registered'))[0];
  assert.equal(source.guide,'Height 8 cm');
  assert.equal(source.chartId,null);
  assert.deepEqual(await sellerSizeGuides(db,'foreign','registered'),[]);
  assert.deepEqual(await sellerSizeGuides(db,f.ctx.actorId,'maker'),[]);
  const take={...f.ctx,requestId:'reuse-size-chart',expectedRevision:String(reused.revision),now:f.now+5};
  const selection={draftId:copy.id,productId:source.productId,versionId:source.versionId,copyText:true,copyChart:true};
  await assert.rejects(copyApprovedSizeGuide(db,take,'registered',selection,bucket),/off for this shop/);
  await policy('on');
  assert.equal((await sellerSizeGuides(db,f.ctx.actorId,'registered','cup'))[0].chartId,saved.id);
  await assert.rejects(copyApprovedSizeGuide(db,take,'registered',{...selection,versionId:'stale'},bucket),/guide changed/);
  await assert.rejects(copyApprovedSizeGuide(db,take,'maker',selection,bucket));
  const library=async(mode:'on'|'paused')=>{
    const key='sizeGuideLibrary', {setting}=await readControl(db,key);
    return saveControl(db,'reviewer',{key,rule:{mode,shops:[],checks:[]},reason:'Check the library',revision:setting.revision,starts:null,currentStart:null});
  };
  await library('paused');
  await assert.rejects(copyApprovedSizeGuide(db,take,'registered',selection,bucket),/Copying size guides is off/);
  assert.deepEqual(await sellerSizeGuides(db,f.ctx.actorId,'registered'),[]);
  const plain=await copySellerIntakeProduct(db,{...f.ctx,requestId:'copy-no-guide'},'registered',review.productId);
  assert.equal((await getProductWorkspace(db,f.ctx.actorId,plain.id)).answers.sizeGuide,undefined);
  await library('on');
  const libraryBefore=await readControl(db,'sizeGuideLibrary');
  f.setBeforeBatch(()=>void f.sqlite.prepare('UPDATE marketplace_settings SET value=? WHERE "key"=?').run(
    JSON.stringify({...libraryBefore.setting,revision:'changed',rule:{mode:'paused',shops:[],checks:[]}}),'control:sizeGuideLibrary'));
  await assert.rejects(copyApprovedSizeGuide(db,take,'registered',selection,bucket));
  assert.equal(stored.size,1);
  assert.deepEqual((await getProductWorkspace(db,f.ctx.actorId,copy.id)).mediaIds,[]);
  await library('on');
  const copied=await copyApprovedSizeGuide(db,take,'registered',selection,bucket);
  const destination=await getProductWorkspace(db,f.ctx.actorId,copied.id);
  const duplicate=destination.mediaIds[0];
  assert.ok(isSizeChart(duplicate)&&duplicate!==saved.id);
  assert.equal(destination.answers.sizeGuide,'Height 8 cm');
  assert.equal(destination.answers.dimensions,'Width 6 cm');
  assert.deepEqual(destination.offers,reused.offers);
  assert.equal(await getProductMediaObject(db,duplicate),null);
  assert.equal(stored.size,2);
  await library('paused');
  assert.deepEqual(await copyApprovedSizeGuide(db,take,'registered',selection,bucket),copied);
  assert.equal(stored.size,2);
  assert.deepEqual((await getProductWorkspace(db,f.ctx.actorId,attached.id)).mediaIds,['photo',saved.id]);
  await policy('paused');
  // A hidden, unchanged chart must never block another edit to a live listing.
  const update=await saveProductWorkspace(db,{...edit,requestId:'chart-fix',expectedRevision:String(attached.revision),now:f.now+5},
    {...input,answers:{...input.answers,nameEn:'Updated fictional cup'}});
  await rebaseProductWorkspace(db,{...f.ctx,requestId:'chart-compare',expectedRevision:String(result.revision),now:f.now+6},
    {draftId:update.id,publicVersionId:result.versionId,expectedDraftRevision:String(update.revision),retainDraft:true});
  const next=await submitProductIntake(db,{...sendCtx,requestId:'chart-resend',expectedRevision:String(update.revision),now:f.now+7},
    {...request,versionId:update.versionId,replaceVersionId:sent.versionId,expectedCaseRevision:String(result.caseRevision)});
  const changed=await getProductPublicationReview(db,'reviewer',next.caseId);
  await reviewProductPublication(db,{...reviewer,requestId:'chart-republish',expectedRevision:String(changed.revision),now:f.now+8},
    {...publish,caseId:next.caseId,versionId:changed.candidate.versionId,expectedCaseRevision:String(next.revision)});
  assert.equal((await getProductMediaObject(db,saved.id))?.productStatus,'archived');
  await policy('on');
  assert.equal((await getProductMediaObject(db,saved.id))?.productStatus,'published');
  const key='sizeChartImages', starts=Date.now()+300000;
  const plan={key,rule:{mode:'paused',shops:[],checks:[]},reason:'Pause after review',revision:(await readControl(db,key)).setting.revision,starts,currentStart:null};
  await saveControl(db,'reviewer',plan);
  const current=await readControl(db,key,'registered',starts-1);
  const after=await readControl(db,key,'registered',starts);
  assert.equal(current.enabled,true);
  assert.equal(after.enabled,false);
  await assert.rejects(db.batch(after.guards()));
  await saveControl(db,'reviewer',{...plan,rule:{mode:'on',shops:[],checks:[]},reason:'Keep chart photos available',revision:current.setting.revision,starts:null,currentStart:starts});
  await assert.rejects(db.batch(current.guards()));
  assert.equal((await readControl(db,key,'registered',starts+1)).enabled,true);
});
