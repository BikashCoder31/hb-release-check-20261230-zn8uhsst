'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Check, Landmark } from 'lucide-react';
import {askBeforeChange} from '@/components/ui/ask-before-change';
import { Input } from '@/components/ui/input';
import {useRouter} from 'next/navigation';
import {useOwnedFormScope} from '@/components/forms/use-owned-form-scope';
import {sellerAccessDenied,SELLER_ACCESS_EVENT} from '@/lib/sellers/client-access';
import {ACTOR_INTENT_HEADER} from '@/lib/http/actor-intent';
import {ProtectedChangeRequestForm} from './protected-change-request-form';
import type {BankDetails} from '@/lib/sellers/bank-details';
type BankFormState={status:string;revision:string;userId:string;caseId:string|null;permissionId:string|null;identityRevision:number;bankRevision:number;activeCase:boolean;reviewOpen:boolean;canAdd:boolean;canRemove:boolean;correction:boolean;verifiedAccount:{bankName:string;lastFour:string}|null;pendingAccount:{bankName:string;lastFour:string}|null};

type BankProps={accountId:string;caseId?:string;defaults?:BankDetails;allowedFields?:readonly string[];
  overview?: boolean; correctionRequired?: boolean;
};
export function SellerBankDetailsForm(props:BankProps) {
  const scope=useOwnedFormScope(JSON.stringify([props.accountId,props.caseId??null]));
  return <OwnedSellerBankDetailsForm key={scope.key} {...props} isCurrent={scope.isCurrent}/>;
}
function OwnedSellerBankDetailsForm({accountId,caseId,defaults,allowedFields,overview=false,correctionRequired=false,isCurrent}:BankProps&{isCurrent:()=>boolean}) {
  const router=useRouter();const [state, setState] = useState<BankFormState | null>(null);
  const pending=useRef<FormData|null>(null);const [hasPending,setHasPending]=useState(false);
  const [message, setMessage] = useState('Loading bank details status…');
  const bankPanel = useRef<HTMLElement>(null);
  const bankLoaded = state !== null;
  useEffect(() => {
    if (!bankLoaded || location.hash !== '#bank-details') return;
    // The form expands after its first read. Avoid moving someone already typing.
    const panel = bankPanel.current;
    if (!panel || (document.activeElement !== document.body && document.activeElement !== panel)) return;
    panel.scrollIntoView({ block: 'start' });
    panel.focus({ preventScroll: true });
  }, [bankLoaded]);
  const [busy, setBusy] = useState(false);const[accessDenied,setAccessDenied]=useState(false);
  function deny(){if(!isCurrent())return;setAccessDenied(true);sellerAccessDenied(accountId);router.refresh();}
  async function load(signal?:AbortSignal) {
    const response = await fetch('/api/seller/bank-details'+(caseId?`?caseId=${encodeURIComponent(caseId)}`:''), { cache: 'no-store', headers:{[ACTOR_INTENT_HEADER]:accountId},signal });
    const body = await response.json() as BankFormState & {error?:string};
    if(!isCurrent())throw new Error('This bank workspace changed.');
    if(response.status===401||response.status===403){deny();throw new Error('Your account access changed. Refresh before continuing.');}
    if (!response.ok) throw new Error(body.error ?? 'Bank details could not be loaded.');
    if(body.userId!==accountId||typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision)||(caseId&&body.caseId!==caseId))throw new Error('The current bank workspace could not be confirmed. Refresh before continuing.');
    return body;
  }
  const loadInitial=useEffectEvent((signal:AbortSignal)=>{void load(signal).then(body=>{if(!signal.aborted&&isCurrent()){setState(body);setMessage('');}}).catch(error=>{if(!signal.aborted&&isCurrent())setMessage(error.message);});});
  useEffect(()=>{const controller=new AbortController();void Promise.resolve().then(()=>{if(!controller.signal.aborted)loadInitial(controller.signal);});return()=>controller.abort();},[]);
  const checkFocused=useEffectEvent((active:()=>boolean)=>{void load().then(body=>{if(active()&&isCurrent()&&state&&body.revision!==state.revision&&!pending.current)setMessage('Your bank details changed. Refresh this page before making another change.');}).catch(error=>{if(active()&&isCurrent())setMessage(error.message);});});
  useEffect(()=>{let active=true;const check=()=>checkFocused(()=>active);window.addEventListener('focus',check);return()=>{active=false;window.removeEventListener('focus',check);};},[]);
  useEffect(()=>{const denied=(event:Event)=>{if(isCurrent()&&(event as CustomEvent<{actorId?:string}>).detail?.actorId===accountId){setAccessDenied(true);router.refresh();}};window.addEventListener(SELLER_ACCESS_EVENT,denied);return()=>window.removeEventListener(SELLER_ACCESS_EVENT,denied);},[accountId,isCurrent,router]);
  const [editor,setEditor]=useState<'account'|'file'|null>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const [selected,setSelected]=useState(false);
  const saving=useRef(false);
  const [failed,setFailed]=useState(false);

  async function send(data:FormData) {
    if(!isCurrent()||accessDenied||!state||saving.current)return;
    if(!pending.current){
      data.set('revision',state.revision);
      data.set('accountId',state.userId);
      data.set('commandId',crypto.randomUUID());
      if(state.permissionId && state.caseId && caseId){
        data.set('changeRequestId',state.caseId);
        data.set('permissionId',state.permissionId);
      }
      pending.current=data;
      setHasPending(true);
    }
    const removing=pending.current.get('action')==='remove';
    saving.current=true;
    setBusy(true);
    setFailed(false);
    try {
      const response=await fetch('/api/seller/bank-details',{method:'POST',headers:{[ACTOR_INTENT_HEADER]:accountId},body:pending.current});
      const body=await response.json() as {error?:string;ok?:boolean};
      if(!isCurrent())return;
      if(response.status===401||response.status===403){deny();return;}
      if(!response.ok){
        if(response.status<500&&![408,429].includes(response.status)){
          pending.current=null;
          setHasPending(false);
        }
        throw new Error(body.error??'We couldn’t save your bank details. Check the form and try again.');
      }
      if(body.ok!==true)throw new Error('We couldn’t confirm the change. Retry the same submission.');
      const next=await load();
      if(!isCurrent())return;
      setState(next);
      pending.current=null;
      setHasPending(false);
      setEditor(null);
      setSelected(false);
      setMessage(removing?'We removed the document and account from review. You can add the correct details here.':
        'Bank details submitted for review. Payouts remain blocked until verification is complete.');
      router.refresh();
    }catch(error){
      if(!isCurrent())return;
      setFailed(true);
      setMessage(error instanceof Error?error.message:'We couldn’t confirm the change. Retry the same submission.');
    }finally{
      saving.current=false;
      if(isCurrent())setBusy(false);
    }
  }

  async function remove(){
    if(!state?.canRemove||pending.current||busy)return;
    if(!await askBeforeChange('This takes the document and bank account out of review. We keep a private history. Add the correct account and a new document before your first payout. Your shop and orders stay as they are.', 'Remove bank document'))return;
    const data=new FormData();
    data.set('action','remove');
    await send(data);
  }
  function submit(event:React.SyntheticEvent<HTMLFormElement, SubmitEvent>){
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    if(editor==='file')data.set('action','replaceFile');
    void send(data);
  }
  if(accessDenied)return <p role="alert">Seller access changed. Reopen Earnings before continuing.</p>;
  const proposed=state?.pendingAccount;
  const missing=state?.status==='missing';
  const correcting=state?.correction || (correctionRequired && state?.status==='pending');
  const verified=state?.status==='verified';
  const recheck=state && !['missing','pending','verified'].includes(state.status);
  const scoped=!!caseId&&!!state?.permissionId;
  const editing=!!state && (scoped || (!caseId && state.canAdd && (missing || (state.status==='pending' && (!proposed || editor)))));
  const label=missing?'Not added':correcting||recheck?'Changes needed':verified&&!state.reviewOpen?'Verified':'Under review';
  const account=proposed??state?.verifiedAccount;
  const info=missing ? (state?.canAdd?'You can start selling before you add a bank account. We’ll check it before your first payout.':'You can add your account in Earnings once your shop is approved. We’ll check it before your first payout.')
    : correcting?'Check the review note and send the correct bank document.'
    : state?.status==='pending'&&!state.canAdd&&!scoped?'Open the bank review to see which changes you can make.'
    : recheck?'We need to check your bank details again before a payout. Open the review or request a change.'
    : verified ? (state?.reviewOpen?'Your current account stays on file while we check the change.':state?.activeCase?'Your account is verified. Payouts are still on hold. Open the review to see why.':'We’ve checked your bank account.')
    : 'We’re checking your bank details. You can still take orders once your shop and products are approved.';
  const protectedChange=state&&!['missing','pending'].includes(state.status)&&!state.activeCase;
  return <section id="bank-details" ref={bankPanel} tabIndex={-1} aria-labelledby="bank-title" className="min-w-0 scroll-mt-28 space-y-4 rounded-2xl border border-[#E4DACA] bg-white p-4 text-[#14213D] sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="bank-title" className="text-lg font-bold">{overview?'Bank details':'Bank details for payouts'}</h2>
      {state && <span className={'inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-semibold '+(label==='Verified'?'bg-[#DFECE4] text-[#236548]':label==='Changes needed'?'bg-[#FFF0DA] text-[#79440C]':'bg-[#E3E9F4] text-[#264880]')}>
        {label==='Verified'&&<Check aria-hidden="true" className="size-4"/>}{label}</span>}
    </div>
    {account&&<div className="flex min-w-0 items-center gap-3 rounded-xl bg-[#F7F4EE] p-3">
      <Landmark className="size-5 shrink-0 text-[#236548]" aria-hidden="true" />
      <strong className="min-w-0 text-sm [overflow-wrap:anywhere]">{account.bankName} · Account ending {account.lastFour}</strong>
    </div>}
    {state&&<p className="text-sm leading-relaxed text-[#46536F]">{info}</p>}
    {message&&<p role={failed?'alert':'status'} className={'text-sm '+(failed?'text-red-800':'text-[#46536F]')}>{message}</p>}
    {state?.caseId&&!caseId&&!missing&&<a className="section-link inline-flex min-h-11 items-center" href={`/seller/requests/changes/${encodeURIComponent(state.caseId)}`}>View bank review →</a>}
    {hasPending&&!busy&&<div className="space-y-2">
      <p className="text-sm">Retry to confirm the same change. We’ll check if it was already saved.</p>
      <Button type="button" size="workspace" onClick={()=>void send(new FormData())}>Retry the same submission</Button>
    </div>}
    {protectedChange&&<details className="space-y-3"><summary className="inline-flex min-h-11 cursor-pointer items-center rounded-lg border border-[#D7C4A9] px-3 text-sm font-semibold">Change bank account</summary>
      <ProtectedChangeRequestForm kind="bank" fields={['payoutBeneficiary','bankName','bankBranch','bankAccountNumber','bank_verification']}
        identityRevision={state.identityRevision} bankRevision={state.bankRevision} accountId={state.userId} onSaved={()=>{if(!isCurrent())return;void load().then(body=>{if(isCurrent())setState(body);}).catch(error=>{if(isCurrent())setMessage(error.message);});}}/>
    </details>}
    {proposed&&!caseId&&!editor&&!hasPending&&<>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="workspace" variant="outline" onClick={()=>setEditor('file')}>{correcting?'Fix bank document':'Replace document'}</Button>
        <Button type="button" size="workspace" variant="outline" onClick={()=>setEditor('account')}>Edit bank details</Button>
        {state.canRemove&&<button type="button" className="min-h-11 px-2 text-sm font-semibold text-[#A8232E] underline" onClick={()=>void remove()}>Remove document</button>}
      </div>
      {!state.canRemove&&<p className="text-sm">Removing this document is paused. You can still replace it.</p>}
    </>}
    {editing&&<form key={state.revision} data-form-id="seller.bank-details" onSubmit={submit} className="min-w-0 space-y-4">
      <p className="text-sm">{editor==='file'?'We’ll keep the same account and check the new document.':'Use the name on your bank account. Never enter a banking password, PIN or one-time code.'}</p>
      <fieldset disabled={busy||hasPending} className="grid min-w-0 gap-4 sm:grid-cols-2">
        {editor!=='file'&&([['payoutBeneficiary','Name on bank account'],['bankName','Bank name'],['bankBranch','Branch'],['bankAccountNumber','Account number']] as const).map(([name,title])=>
          <label key={name} className="min-w-0 space-y-2 text-sm">{title} *<Input name={name} className="min-h-11" required minLength={name==='bankAccountNumber'?4:3} maxLength={name==='bankAccountNumber'?40:160} autoComplete="off" spellCheck={false}
            defaultValue={defaults?.[name]} readOnly={!!allowedFields&&!allowedFields.includes(name)}/></label>)}
        <div className="min-w-0 space-y-2 text-sm sm:col-span-2">
          <label htmlFor="payout-bank-evidence">Bank document showing your name and account number *</label>
          <Input ref={fileInput} id="payout-bank-evidence" name="bankVerification" type="file" className="min-h-11 min-w-0 file:align-middle" required accept="application/pdf,image/jpeg,image/png"
            onChange={e=>setSelected(!!e.currentTarget.files?.length)} aria-describedby="bank-file-hint"/>
          <p id="bank-file-hint">For example, a bank statement. Use a PDF, JPG or PNG up to 5 MB. This file stays private.</p>
          {selected&&<div className="flex flex-wrap gap-4">
            <button type="button" className="min-h-11 font-semibold underline" onClick={()=>fileInput.current?.click()}>Change file</button>
            <button type="button" className="min-h-11 font-semibold text-[#A8232E] underline" onClick={()=>{
              if(fileInput.current){fileInput.current.value='';fileInput.current.focus();}setSelected(false);
            }}>Remove selected file</button>
          </div>}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-3">
        {!hasPending&&<Button size="workspace" type="submit" className="h-auto min-h-11 max-w-full whitespace-normal" disabled={busy}>{editor==='file'?'Send replacement for review':'Submit bank details for review'}</Button>}
        {editor&&!hasPending&&<Button type="button" variant="outline" size="workspace" onClick={()=>{setEditor(null);setSelected(false);setMessage('');}}>Cancel</Button>}
      </div>
    </form>}
    {busy&&<output className="block text-sm">Saving your change…</output>}
  </section>;
}
