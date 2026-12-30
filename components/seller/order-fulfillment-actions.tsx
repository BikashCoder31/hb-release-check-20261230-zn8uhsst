'use client';
import {PackingPhoto} from './packing-photo';
import {PackingIllustration} from '@/components/orders/packing-illustration';
import type {PhotoNeed} from '@/lib/orders/packing-photos';
import {useState} from 'react';
import {useRouter} from 'next/navigation';
import {OrderOfferDetails} from '@/components/commerce/order-offer-details';
import {Button} from '@/components/ui/button';
import {useOwnedFormScope} from '@/components/forms/use-owned-form-scope';
import {useActionRecovery} from '@/components/orders/use-action-recovery';
import {sellerAccessDenied} from '@/lib/sellers/client-access';
import type {FulfillmentItem,SellerFulfillmentAction} from '@/lib/db/repositories/fulfillment';
import {packedWeightRange,parsePackedWeightKg} from '@/lib/shipping/packed-weight';
import {PackedWeightInput} from './packed-weight-input';
import {stepsForItems,type PackingScope} from '@/lib/control-centre/packing';
import type { PackingList } from '@/lib/control-centre/features';
type Props={photoNeeds?:PhotoNeed[];photosAvailable?:boolean;packingScope?:PackingScope;checklist?:PackingList;orderId:string;actorId:string;items:readonly Pick<FulfillmentItem,'id'|'productName'|'quantity'|'fulfillmentStatus'|'offerSnapshot'>[];parcelWeight?:{prefilledGrams:number|null}};
const actions=['start_packing','ready_for_pickup'];
export function SellerOrderFulfillmentActions(props:Props){const scope=useOwnedFormScope(JSON.stringify([props.actorId,props.orderId]));return <OwnedActions key={scope.key} {...props} isCurrent={scope.isCurrent}/>;}
function OwnedActions({orderId,actorId,photoNeeds=[],photosAvailable=false,items,isCurrent,parcelWeight,checklist:base,packingScope}:Props&{isCurrent:()=>boolean}){
 const router=useRouter(),[selected,setSelected]=useState<string[]>([]),[selectionMessage,setSelectionMessage]=useState('');
 const [enteredWeight,setEnteredWeight]=useState<string|null>(null),[weightInvalid,setWeightInvalid]=useState(false);
 const [checked,setChecked]=useState<number[]>([]);
 const eligible=items.filter(item=>['confirmed','packing'].includes(item.fulfillmentStatus));
 const packingIds=eligible.filter(item=>item.fulfillmentStatus==='packing'&&(eligible.length===1||selected.includes(item.id))).map(item=>item.id);
 const checklist=stepsForItems(base,packingScope,packingIds);
 const photos=photoNeeds.filter(item=>packingIds.includes(item.id));
 const missingPhoto=photos.some(item=>!item.saved);
 const complete=!checklist||checklist.checks.every((_,i)=>checked.includes(i));
 const displayedWeight=enteredWeight ?? (parcelWeight?.prefilledGrams==null?'':String(parcelWeight.prefilledGrams/1000));
 const recovery=useActionRecovery({actorId,sourceId:orderId,endpoint:`/api/seller/orders/${encodeURIComponent(orderId)}/fulfillment`,storageKey:`hastabazaar:preparation:${actorId}:${orderId}`,actions,isCurrent,onDenied:()=>{sellerAccessDenied(actorId);router.refresh();}});
 async function submit(action:SellerFulfillmentAction){
  const from=action==='start_packing'?'confirmed':'packing';
  const matching=items.filter(item=>item.fulfillmentStatus===from);
  const itemIds=eligible.length===1 ? matching.map(item=>item.id) : matching.filter(item=>selected.includes(item.id)).map(item=>item.id);
  if(!itemIds.length){setSelectionMessage('Select the exact items for this action.');return;}setSelectionMessage('');
  if(action==='ready_for_pickup'&&missingPhoto){setSelectionMessage('Save a photo of each marked item first.');return;}
  if(action==='ready_for_pickup'&&!complete){setSelectionMessage('Tick each packing step first.');return;}
  const needsWeight=action==='ready_for_pickup'&&parcelWeight!==undefined;
  const grams=needsWeight?parsePackedWeightKg(displayedWeight):null;
  if(needsWeight&&grams===null){setWeightInvalid(true);setSelectionMessage(packedWeightRange);return;}
  const note=action==='start_packing'?'Started actual preparation of the selected items.':'The selected items are packed and ready for carrier pickup.';
  if(await recovery.run(action,{action,itemIds,note,...(action==='ready_for_pickup'&&checklist?{checklist:checklist.optional?{...checklist,optional:checklist.optional.filter((_,i)=>checked.includes(checklist.checks.length+i))}:checklist}:{}),...(grams===null?{}:{packedParcelWeightGrams:grams})})&&isCurrent()){
    setSelected([]);setChecked([]);setEnteredWeight(null);setWeightInvalid(false);router.refresh();
  }
 }
 if(recovery.denied)return <p role="alert">Seller access changed. Reopen this order with current access.</p>;
 if (!eligible.length && !recovery.pending && !recovery.message) return null;
 return <div className="space-y-3 [&_button]:min-h-11">
 {eligible.length > 1 ? <fieldset disabled={recovery.blocked} className="space-y-2"><legend className="mb-2 text-sm font-semibold">Select the items to update</legend>{eligible.map(item=><label key={item.id} className="flex min-h-11 items-start gap-2 rounded-lg border bg-card p-3 text-sm"><input type="checkbox" checked={selected.includes(item.id)} onChange={event=>{setChecked([]);setSelected(values=>event.target.checked?[...values,item.id]:values.filter(id=>id!==item.id));}}/><span>{item.productName} × {item.quantity} · {item.fulfillmentStatus==='confirmed'?'Awaiting preparation':'Preparing'}<OrderOfferDetails offer={item.offerSnapshot}/></span></label>)}</fieldset> : null}
 {recovery.pending?<div className="space-y-2"><p>The original action still needs confirmation. Its private entries stay only in this open page.</p>{recovery.canRetry?<Button disabled={recovery.busy} onClick={()=>void recovery.retry()}>Retry the same saved action</Button>:null}{recovery.reference?<Button disabled={recovery.busy} onClick={()=>void recovery.check()}>Check original saved outcome</Button>:null}{recovery.rejected?<Button disabled={recovery.busy} onClick={recovery.reviewAgain}>Review current items for a new attempt</Button>:null}</div>:<div className="space-y-2">
  {eligible.some(item=>item.fulfillmentStatus==='confirmed')?<Button className="min-h-11 w-full bg-[#A8232E] text-white hover:bg-[#8F1D27]" disabled={recovery.blocked} onClick={()=>void submit('start_packing')}>Start preparing</Button>:null}
  {eligible.some(item=>item.fulfillmentStatus==='packing')?<>
    {checklist && <fieldset className="space-y-1 rounded-xl border bg-white p-4" disabled={recovery.blocked}>
      <legend className="px-2 font-semibold">Before you close the package</legend>
      {[...checklist.checks,...(checklist.optional??[])].map((line,i)=>{
        const illustration = packingIds.length
          ? packingScope?.packingExamples?.find(example => example.step === line)?.illustration
          : undefined;
        return <div key={line}>
          <label className="flex min-h-11 items-start gap-3 py-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#A8232E]" checked={checked.includes(i)}
              onChange={event=>setChecked(ids=>event.target.checked?[...ids,i]:ids.filter(n=>n!==i))}/>
            <span className="min-w-0 wrap-anywhere">{line}{i>=checklist.checks.length && <span className="block text-slate-600">Optional</span>}</span>
          </label>
          {illustration && <div className="pl-8"><PackingIllustration illustration={illustration}/></div>}
        </div>;
      })}
      <output className="block text-sm">{complete?(checklist.optional?.length?'All required steps checked.':'All steps checked.'):'Tick each required step for the items you selected before marking them ready.'}</output>
    </fieldset>}
    {photos.map(item=><PackingPhoto key={item.id} actorId={actorId} orderId={orderId} itemId={item.id} name={items.find(i=>i.id===item.id)!.productName} saved={item.saved} available={photosAvailable}/>)}
    {parcelWeight?<PackedWeightInput label="Packed parcel weight (kg)" value={displayedWeight} required disabled={recovery.blocked}
      invalid={weightInvalid} hint={weightInvalid?packedWeightRange:'Weigh the whole parcel, including its packaging.'}
      onChange={value=>{setEnteredWeight(value);setWeightInvalid(false);setSelectionMessage('');}}/>:null}
    {missingPhoto&&<p className="text-sm font-semibold">Save each packing photo above to mark these items ready.</p>}
    <p className="text-sm">Mark ready only when the parcel is packed. For automatic pickup, the courier gets your saved pickup address and shop phone number.</p>
    <Button className="min-h-11 w-full bg-[#A8232E] text-white hover:bg-[#8F1D27]" disabled={recovery.blocked||!complete||missingPhoto} onClick={()=>void submit('ready_for_pickup')}>Mark ready for pickup</Button>
  </>:null}
 </div>}
<output className="block" aria-live="polite">{recovery.message||selectionMessage}</output></div>;
}
