'use client';
import { askBeforeChange } from '@/components/ui/ask-before-change';
import { Button } from '@/components/ui/button';
import {useEffect,useState} from 'react';
import {useRouter} from 'next/navigation';
import {ConfiguredFields} from '@/components/forms/configured-fields';
import {usePublishedFormConfig} from '@/components/forms/form-config-client';
import {readConfiguredSubmission,configuredJsonPayload} from '@/lib/forms/client-submission';
import type {PublicProfileValues} from '@/lib/sellers/public-profile-types';
import {PublicProfileFields,PublicProfilePreview,profileDate,profileLabels,type PublicProfileWorkspace} from './public-profile-fields';
import {usePublicProfileCommand,PublicProfileCommandFeedback} from './public-profile-command';
import {isOpenCorrection} from '@/lib/sellers/profile-sections';
import {PublicProfileUpload} from './public-profile-upload';
const baseKeys=['publicName','publicCity'];
type EditorProps={sellerId:string;workspace:PublicProfileWorkspace};
export function PublicProfileEditor(props:EditorProps){return <OwnedPublicProfileEditor key={JSON.stringify([props.workspace.ownerId,props.sellerId])} {...props}/>;}
function OwnedPublicProfileEditor({sellerId,workspace}:EditorProps){
 const router=useRouter(),catalog=usePublishedFormConfig('seller.maker-profile'),[value,setValue]=useState(workspace.draft?.values??workspace.state.current),[revision,setRevision]=useState(workspace.draft?.revision??null),[baseVersion,setBaseVersion]=useState(workspace.draft?.baseVersion??workspace.state.version),[saved,setSaved]=useState(JSON.stringify(workspace.draft?.values??workspace.state.current));
 const command=usePublicProfileCommand('/api/seller/public-profile',(result,body)=>{if(body.action==='save_draft'){setRevision((result as {revision:string}).revision);setSaved(JSON.stringify(body.values));}},{sellerId,ownerId:workspace.ownerId});
 const [uploaded,setUploaded]=useState<PublicProfileWorkspace['media']>([]),media=[...workspace.media,...uploaded.filter(item=>!workspace.media.some(existing=>existing.id===item.id))];
 const [observedAt,setObservedAt]=useState(workspace.observedAt),[seenDraftRevision,setSeenDraftRevision]=useState(workspace.draft?.revision??null);
 useEffect(()=>{const timer=setTimeout(()=>setObservedAt(Math.max(workspace.observedAt,workspace.state.nextNormalSubmissionAt)),Math.max(0,workspace.state.nextNormalSubmissionAt-workspace.observedAt));return()=>clearTimeout(timer);},[workspace.observedAt,workspace.state.nextNormalSubmissionAt]);
 const changed=JSON.stringify(value)!==saved,stale=baseVersion!==workspace.state.version,candidate=workspace.candidate,draftConflicted=(workspace.draft?.revision??null)!==seenDraftRevision&&(workspace.draft?.revision??null)!==revision,lockedUntil=observedAt<workspace.state.nextNormalSubmissionAt;
 async function submit(event:React.SyntheticEvent<HTMLFormElement>){event.preventDefault();if(!catalog.config||!revision)return;
  try{const answers=readConfiguredSubmission(event.currentTarget,catalog.config,baseKeys);await command.run({action:'submit',draftRevision:revision,baseVersion,...configuredJsonPayload(catalog.config,answers.answers,baseKeys)});}catch(error){command.setMessage(error instanceof Error?error.message:'Review the form answers.');}}
 if(command.accessDenied)return <p role="alert">Seller workspace access changed. Reopen Seller Studio before entering private details.</p>;
 return <section className="mt-7 space-y-6" aria-label="Reviewed public profile"><div id="shop-preview" tabIndex={-1} className="scroll-mt-28 rounded-xl border p-4"><h2 className="font-heading text-2xl">How your profile looks</h2><p className="my-3 text-sm">{workspace.state.lastNormalPublicationAt===null?'We have no earlier publication date for your shop.':`Published ${profileDate(workspace.state.lastNormalPublicationAt)}.`} {workspace.state.nextNormalSubmissionAt?`You can send the next update on ${profileDate(workspace.state.nextNormalSubmissionAt)} (Nepal time).`:'You can prepare and submit a profile for review.'}</p><PublicProfilePreview value={workspace.state.current} media={workspace.media}/></div>
  {workspace.state.historyNeedsReview?<p role="alert">Staff need to check the date of your last update. You can still save a draft or choose Urgent fixes above.</p>:null}
  {candidate?<div className="space-y-2 rounded-xl border p-4"><h3 className="font-semibold">{decisionLabel(candidate.status)}</h3><p className="text-sm">Sent on {profileDate(candidate.firstSubmittedAt)}. Customers only see published changes.</p>{candidate.reviewReason?<p>{candidate.reviewReason}</p>:null}<details><summary className="min-h-11 content-center cursor-pointer underline">See what you sent</summary><PublicProfilePreview value={candidate.values} media={workspace.media}/></details>{['submitted','approved','changes_requested','needs_rebase'].includes(candidate.status)?<form data-form-id="seller.public-profile-withdrawal" onSubmit={async event=>{event.preventDefault();if(!(await askBeforeChange('Withdraw this profile proposal from review?')))return;const data=new FormData(event.currentTarget);void command.run({action:'withdraw',candidateId:candidate.id,expectedVersion:candidate.version,reason:data.get('reason')});}}><fieldset disabled={command.locked} className="space-y-2"><label className="block text-sm">Why withdraw this proposal?<input name="reason" required minLength={10} maxLength={1000} className="block w-full rounded-lg border p-3"/></label><Button type="submit" variant="workspace-destructive" size="workspace">Withdraw proposal</Button></fieldset></form>:null}</div>:null}
  <form id="edit-shop-profile" tabIndex={-1} onSubmit={submit} className="min-w-0 scroll-mt-28 space-y-4 rounded-xl border bg-white p-4 sm:p-5" data-form-id="seller.maker-profile"><h2 className="font-heading text-2xl">Your private draft</h2><p className="text-sm">Edit your shop name, photos and story here. Save your draft first, then send it to Super Admin for review.</p>
   <fieldset disabled={command.locked} className="space-y-4"><PublicProfileFields value={value} onChange={setValue} media={media} config={catalog.config}/><details><summary className="min-h-11 content-center cursor-pointer underline">Preview this private draft</summary><PublicProfilePreview value={value} media={media}/></details>
    {stale?<div role="alert" className="space-y-2"><p>Your shop page changed. Compare it with this draft before saving your edits.</p><Button variant="workspace-outline" size="workspace" type="button" onClick={()=>setBaseVersion(workspace.state.version)}>I checked both versions. Keep my draft.</Button></div>:null}
    {draftConflicted&&workspace.draft?<div role="alert" className="space-y-2"><p>Another tab saved a different draft. Compare the two drafts before saving again.</p><PublicProfilePreview value={workspace.draft.values} media={media}/><Button variant="workspace-outline" size="workspace" type="button" onClick={()=>{setRevision(workspace.draft!.revision);setSeenDraftRevision(workspace.draft!.revision);}}>I checked both drafts. Use my edits next time I save.</Button></div>:null}
    <Button variant="workspace-primary" size="workspace" type="button" disabled={stale||draftConflicted} onClick={()=>void command.run({action:'save_draft',expectedDraftRevision:revision,baseVersion,values:value})}>Save private draft</Button>
    {catalog.config?<ConfiguredFields config={catalog.config} baseKeys={baseKeys}/>:<output className="block">{catalog.message||'Loading review questions. You can still save your private draft.'}</output>}
    <Button variant="workspace-decision" size="workspace" type="submit" disabled={!revision||changed||stale||draftConflicted||workspace.state.historyNeedsReview||lockedUntil||!catalog.canSubmit||['submitted','approved'].includes(candidate?.status??'')}>Submit saved draft for review</Button>
    {lockedUntil?<p className="text-sm">You can keep drafting. Normal submission becomes available {profileDate(workspace.state.nextNormalSubmissionAt)} Nepal time.</p>:null}
    {changed?<p className="text-sm">Save these changes before submitting.</p>:null}
   </fieldset><PublicProfileCommandFeedback command={command}/><Button variant="workspace-outline" size="workspace" type="button" disabled={command.busy} onClick={()=>{router.refresh();catalog.refresh();}}>Refresh shop details and keep my edits</Button>
  </form>
  <PublicProfileUpload sellerId={sellerId} ownerId={workspace.ownerId} disabled={command.locked} onUploaded={item=>{setUploaded(old=>[...old.filter(existing=>existing.id!==item.id),item]);setValue(old=>({...old,media:[...old.media.filter(existing=>!media.some(file=>file.id===existing.mediaId&&file.kind===item.kind)),{mediaId:item.id,caption:''}]}));}}/>
 </section>;
}

const decisions:Record<string,string>={
 submitted:'Sent for review', approved:'Approved', rejected:'Not approved', published:'Published', withdrawn:'Withdrawn',
 changes_requested:'Changes needed', needs_changes:'Changes needed',needs_rebase:'Compare your changes',draft_saved:'Draft saved',
 correction_requested:'Urgent fix requested',correction_applied:'Urgent fix published',correction_authorized:'Staff asked for a fix',
 correction_answered:'Reply sent',correction_clarification:'More details needed',correction_rejected:'Urgent fix declined',
 locations_updated:'Private addresses updated',support_updated:'Contact details updated',
};
function decisionLabel(action:string){
 return Object.hasOwn(decisions,action)?decisions[action]:action.replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
}
export function ProfileReviewHistory({history}:{history:PublicProfileWorkspace['history']}){
 return <section className="min-w-0 rounded-xl border bg-white p-4 sm:p-5" aria-labelledby="profile-review-title">
  <h2 id="profile-review-title" className="font-heading text-2xl">Review history</h2>
  {history.length?<><p className="mt-1 text-sm">Latest updates first. All times are in Nepal time.</p>
   <ol className="mt-3 divide-y">{history.map(item=><li key={item.id} className="min-w-0 space-y-1 py-4 text-sm wrap-anywhere">
    <div className="flex flex-wrap justify-between gap-1"><strong>{decisionLabel(item.action)}</strong>
     <span className="text-muted-foreground">{profileDate(item.createdAt)}</span></div>
     {item.reason&&<p>{item.reason}</p>}</li>)}</ol></>:<p className="mt-2 text-sm">No reviews yet. When you send a shop update, you can follow its progress here.</p>}
 </section>;
}

export function ProfileCorrections({sellerId,workspace}:EditorProps){
 const requests=workspace.corrections.filter(isOpenCorrection);
 return <section aria-labelledby="urgent-title" className="min-w-0 space-y-4">
  <div><h2 className="font-heading text-2xl" id="urgent-title">Urgent fixes</h2>
  <p className="mt-1 text-sm leading-6">Use this if your shop shows a mistake or private information. A Super Admin checks only the details you select. Your saved draft and next update date stay the same.</p></div>
  {requests.map(item=><CorrectionEditor key={item.id} sellerId={sellerId} workspace={workspace} correction={item}/>)}
  <CorrectionEditor sellerId={sellerId} workspace={workspace}/>
 </section>;
}
type CorrectionProps={sellerId:string;workspace:PublicProfileWorkspace;correction?:PublicProfileWorkspace['corrections'][number]};
function CorrectionEditor(props:CorrectionProps){return <OwnedCorrectionEditor key={JSON.stringify([props.workspace.ownerId,props.sellerId,props.correction?.id??'new'])} {...props}/>;}
function OwnedCorrectionEditor({sellerId,workspace,correction}:CorrectionProps){
 const [scope,setScope]=useState<readonly (keyof PublicProfileValues)[]>(correction?.fields??[]),[desired,setDesired]=useState({...workspace.state.current,...correction?.desired}),command=usePublicProfileCommand('/api/seller/public-profile',undefined,{sellerId,ownerId:workspace.ownerId});
 if(command.accessDenied)return <p role="alert">Seller workspace access changed. Reopen Seller Studio before entering private details.</p>;
 return <section className="min-w-0 space-y-3 rounded-xl border bg-white p-4 sm:p-5">
   <h3 className="font-semibold">{correction?correction.status==='requested'?'Sent for review':correction.status==='clarification'?'Staff need more details':'Staff asked for a fix':'Request a fix'}</h3>
   {correction?<p className="text-sm wrap-anywhere">{correction.reviewReason??correction.reason}{correction.nextUpdateAt?` Next update on ${profileDate(correction.nextUpdateAt)} Nepal time.`:''}</p>:null}
  <form data-form-id="seller.public-profile-correction" className="space-y-4" onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget),values=Object.fromEntries(scope.map(field=>[field,desired[field]]));void command.run(correction?{action:'answer_correction',correctionId:correction.id,expectedVersion:correction.version,baseVersion:workspace.state.version,desired:values,reason:data.get('reason')}:{action:'request_correction',baseVersion:workspace.state.version,fields:scope,desired:values,category:data.get('category'),reason:data.get('reason')});}}>
   <fieldset disabled={command.locked} className="min-w-0 space-y-4">{!correction?<><label className="block text-sm">What went wrong?<select name="category" required defaultValue="" className="mt-2 block w-full rounded-lg border p-3" onChange={event=>{
      if(scope.length)return;
      if(event.target.value==='location_correction')setScope(['publicCity']);
      if(event.target.value==='compromised_link')setScope(['socialLinks']);
    }}><option value="" disabled>Choose a reason</option><option value="location_correction">The city is wrong</option><option value="wrong_detail">Another shop detail is wrong</option><option value="privacy">Private information is visible</option><option value="compromised_link">A link is unsafe</option><option value="staff_requested">Staff asked me to make a change</option></select></label><fieldset className="grid min-w-0 gap-x-4 sm:grid-cols-2"><legend className="mb-2 font-semibold">What needs to change?</legend>{Object.entries(profileLabels).map(([field,label])=><label key={field} className="flex min-h-11 items-center gap-3 text-sm"><input className="size-5 shrink-0" type="checkbox" checked={scope.includes(field as keyof PublicProfileValues)} onChange={event=>setScope(event.target.checked?[...scope,field as keyof PublicProfileValues]:scope.filter(item=>item!==field))}/> {label}</label>)}</fieldset></>:null}
    <PublicProfileFields value={desired} onChange={setDesired} media={workspace.media} scope={scope}/><label className="grid gap-2 text-sm">Tell us what to fix and why<textarea name="reason" required minLength={10} maxLength={1000} rows={3} className="block w-full rounded-lg border p-3"/><span className="text-muted-foreground">Use at least 10 characters. Leave out passwords and ID numbers.</span></label>{!scope.length&&<p className="text-sm">Select at least one detail above, then enter the correct information.</p>}<Button type="submit" variant="workspace-primary" size="workspace" disabled={!scope.length}>{correction?'Send updated details':'Send request for review'}</Button>
   </fieldset><PublicProfileCommandFeedback command={command}/>
  </form></section>;
}
