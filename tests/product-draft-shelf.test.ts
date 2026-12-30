import assert from 'node:assert/strict';
import test from 'node:test';
import { productPublicationDraftFixture, productPublicationFixture } from './helpers/product-publication-fixture';
import { listPrivateDrafts, movePrivateDraft, privateDraftList } from '../lib/products/draft-shelf';
import { listSellerIntakeStarter } from '../lib/products/intake-starter';
import { getProductWorkspace, saveProductWorkspace, submitProductIntake } from '../lib/products/intake-workspace';
import { pricingSubjectAuthority } from '../lib/products/private-price-inputs';
import { getSellerOnboardingChecklist } from '../lib/sellers/onboarding-checklist';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { getSellerReadiness } from '../lib/sellers/readiness';

void test('putting one draft aside preserves its contents and protects both versions from older tabs',async()=>{
  const f=await productPublicationDraftFixture();
  try {
    const {actorId}=f.ctx;
    const {id,revision}=f.attached;
    const seller='registered';
    const command=(requestId:string, rev=revision)=>({actorId,expectedRevision:String(rev),requestId,now:f.now+rev+9});
    const before=await getProductWorkspace(f.db,actorId,id);
    const second=await saveProductWorkspace(f.db,{...command('same-title-second'),expectedRevision:null},
      {...f.input,draftId:null,mediaIds:[],offers:{axes:[],offers:[]}});
    const list=async(older:boolean)=>(await listPrivateDrafts(f.db,actorId,seller,older)).map(row=>row.id);
    const start=async()=>(await listSellerIntakeStarter(f.db,actorId,seller)).unfinishedDrafts.map(row=>row.id);
    const readiness=await getSellerReadiness(f.db,seller,f.now+20);
    const checklist=async()=>JSON.stringify(await getSellerOnboardingChecklist(f.db,{
      ownerId:actorId,sellerId:seller,readiness,stage:readiness.stage,viewer:{kind:'seller'},
    }));
    assert.deepEqual(await list(false),[second.id,id]);
    assert.deepEqual(await list(true),[]);
    const aside=command('one-old-draft');
    await assert.rejects(movePrivateDraft(f.db,{...aside,actorId:'foreign'},seller,id,'put_aside'),/no longer private/);
    await assert.rejects(movePrivateDraft(f.db,aside,'maker',id,'put_aside'),/no longer private/);
    const hidden=await movePrivateDraft(f.db,aside,seller,id,'put_aside');
    assert.deepEqual(hidden,{id,revision:revision+1,older:true});
    assert.deepEqual(await movePrivateDraft(f.db,aside,seller,id,'put_aside'),hidden);
    assert.deepEqual(await list(true),[id]);
    const removed=await privateDraftList(f.db,actorId,seller,'removed',aside.now);
    assert.deepEqual(removed.rows[0].removal,{at:aside.now,until:aside.now+30*86400000,daysLeft:30});
    assert.deepEqual(await list(false),[second.id]);
    assert.deepEqual(await start(),[second.id]);
    assert.ok((await checklist()).includes('draftId='+second.id));
    assert.ok(!(await checklist()).includes('draftId='+id));
    assert.deepEqual(await listPrivateDrafts(f.db,'foreign',seller,true),[]);
    const parked=await getProductWorkspace(f.db,actorId,id);
    assert.equal(parked.putAside,true);
    await assert.rejects(saveProductWorkspace(f.db,command('old-tab-save'),f.input),/put aside/);
    await assert.rejects(saveProductWorkspace(f.db,command('new-save-while-aside',hidden.revision),f.input),/put aside/);
    await assert.rejects(submitProductIntake(f.db,command('old-draft-send',hidden.revision),{
      draftId:id,versionId:parked.versionId!,intent:'help',note:'',replaceVersionId:null,expectedCaseId:null,expectedCaseRevision:null,
    }),/put aside/);
    await assert.rejects(pricingSubjectAuthority(f.db,actorId,{kind:'intake',id,offerId:'base'}));
    await assert.rejects(movePrivateDraft(f.db,command('wrong-revision'),seller,id,'restore'),/changed/);
    const restored=await movePrivateDraft(f.db,command('restore-old-draft',hidden.revision),seller,id,'restore');
    assert.equal(restored.revision,revision+2);
    assert.deepEqual((await privateDraftList(f.db,actorId,seller,'removed',aside.now+2)).rows,[]);
    assert.deepEqual(await list(true),[]);
    assert.deepEqual(await start(),[id,second.id]);
    assert.ok((await checklist()).includes('draftId='+id));
    const current=await getProductWorkspace(f.db,actorId,id);
    assert.equal(current.putAside,undefined);
    for (const key of ['answers','offers','mediaIds','uploads','privateReview','categoryId','formContext'] as const)
      assert.deepEqual(current[key],before[key],key);
    await assert.rejects(saveProductWorkspace(f.db,command('stale-save-after-restore'),f.input),/changed/);
    const saved=await saveProductWorkspace(f.db,command('after-restore-edit',restored.revision),f.input);
    assert.equal(saved.revision,revision+3);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE subject_id=? AND action IN ('product.draft.put_aside','product.draft.restore')").get(id)?.n,2);
  } finally {f.dispose();}
});

void test('a draft already sent to staff stays out of the cleanup list',async()=>{
  const f=await productPublicationFixture();
  try {
    const {actorId}=f.ctx;
    assert.deepEqual(await listPrivateDrafts(f.db,actorId,'registered',false),[]);
    await assert.rejects(movePrivateDraft(f.db,{actorId,requestId:'protect-in-review',expectedRevision:String(f.attached.revision),
      now:f.now+15},'registered',f.attached.id,'put_aside'),/no longer private/);
    assert.equal((await getProductWorkspace(f.db,actorId,f.attached.id)).case?.caseId,f.sent.caseId);
  } finally {f.dispose();}
});

void test('pausing private draft removal still permits restoring a removed draft and recovering the original response',async()=>{
  const f=await productPublicationDraftFixture();
  try {
    const {id,revision}=f.attached;
    const command=(rev:number)=>({...f.ctx,expectedRevision:String(rev),requestId:crypto.randomUUID(),now:f.now+rev+10});
    const first=command(revision);
    const removed=await movePrivateDraft(f.db,first,'registered',id,'put_aside');
    await saveControl(f.db,'reviewer',{key:'draftRemoval',revision:null,currentStart:null,reason:'Pause draft removal',starts:null,
      rule:{mode:'paused',shops:[],checks:[]}});
    assert.deepEqual(await movePrivateDraft(f.db,first,'registered',id,'put_aside'),removed);
    const restored=await movePrivateDraft(f.db,command(removed.revision),'registered',id,'restore');
    assert.equal(restored.older,false);
    await assert.rejects(movePrivateDraft(f.db,command(restored.revision),'registered',id,'put_aside'),/Removing drafts is paused/);
    assert.equal((await listPrivateDrafts(f.db,first.actorId,'registered',false))[0].id,id);
  } finally { f.dispose(); }
});

void test('each removal keeps its agreed number of days, including at the boundary and after a pause',async()=>{
  const f=await productPublicationDraftFixture();
  try {
    const {id,revision}=f.attached, actor=f.ctx.actorId, seller='registered';
    const day=86_400_000, at=Date.now();
    const change=async(recoveryDays:number,mode:'selected'|'paused')=>{
      const prior=await readControl(f.db,'draftRemoval');
      await saveControl(f.db,'reviewer',{key:'draftRemoval',revision:prior.setting.revision,currentStart:null,
        rule:{mode,shops:mode==='selected'?[seller]:[],checks:[],recoveryDays},starts:null,reason:'Test private draft recovery'});
    };
    const list=(view:'drafts'|'removed'|'older',now:number)=>privateDraftList(f.db,actor,seller,view,now);
    const command=(version:number,now:number)=>({actorId:actor,expectedRevision:String(version),requestId:crypto.randomUUID(),now});
    await change(7,'selected');
    assert.equal((await list('drafts',at)).recoveryDays,7);
    assert.equal((await privateDraftList(f.db,'maker-user','maker','drafts',at)).canRemove,false);
    const first=command(revision,at);
    await assert.rejects(movePrivateDraft(f.db,first,seller,id,'put_aside',30),/time in Recently removed changed/);
    const removed=await movePrivateDraft(f.db,first,seller,id,'put_aside',7);
    const oldHead=await getProductWorkspace(f.db,actor,id);
    const readVersion=()=>f.sqlite.prepare('SELECT snapshot_json AS data FROM product_intake_workspace_versions WHERE id=?').get(oldHead.versionId!);
    const original=readVersion();
    await change(1,'paused');
    assert.deepEqual(await movePrivateDraft(f.db,first,seller,id,'put_aside',7),removed);
    assert.deepEqual((await privateDraftList(f.db,'foreign',seller,'removed',at)).rows,[]);
    assert.deepEqual((await list('removed',at+day)).rows[0].removal,{at,until:at+7*day,daysLeft:6});
    assert.equal((await list('removed',at+7*day-1)).rows[0].removal?.daysLeft,1);
    assert.deepEqual((await list('removed',at+7*day)).rows,[]);
    assert.equal((await list('older',at+7*day)).rows[0].removal?.daysLeft,0);
    const restored=await movePrivateDraft(f.db,command(removed.revision,at+7*day+1),seller,id,'restore');
    assert.deepEqual((await getProductWorkspace(f.db,actor,id)).mediaIds,['photo']);
    assert.equal((await list('drafts',at+7*day+2)).rows[0].removal,undefined);
    await change(1,'selected');
    const next=command(restored.revision,at+8*day);
    await movePrivateDraft(f.db,next,seller,id,'put_aside',1);
    assert.deepEqual((await list('removed',next.now)).rows[0].removal,{at:next.now,until:next.now+day,daysLeft:1});
    assert.deepEqual(readVersion(),original);
  } finally {f.dispose();}
});

void test('a changed removal schedule rolls back the draft revision and its receipt',async()=>{
  const f=await productPublicationDraftFixture();
  try {
    const {id,revision}=f.attached;
    const ctx={...f.ctx,requestId:'removal-policy-race',expectedRevision:String(revision),now:Date.now()};
    const starts=Date.now()+86400000;
    f.setBeforeBatch(async()=>{await saveControl(f.db,'reviewer',{key:'draftRemoval',revision:null,currentStart:null,starts,
      rule:{mode:'on',shops:[],checks:[],recoveryDays:15},reason:'Try a scheduled recovery change'});});
    await assert.rejects(movePrivateDraft(f.db,ctx,'registered',id,'put_aside',30),/changed/);
    assert.equal((await getProductWorkspace(f.db,ctx.actorId,id)).revision,revision);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE request_id=?').get(ctx.requestId)?.n,0);
    assert.equal((await privateDraftList(f.db,ctx.actorId,'registered','drafts',starts-1)).recoveryDays,30);
    assert.equal((await privateDraftList(f.db,ctx.actorId,'registered','drafts',starts)).recoveryDays,15);
    assert.equal((await movePrivateDraft(f.db,ctx,'registered',id,'put_aside',30)).older,true);
  } finally {f.dispose();}
});
