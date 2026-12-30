'use client';

import { useState } from 'react';
import { taskTime } from '@/lib/admin/task-time';
import { brandKey, maxBrandLength, reviseBrands, visibleBrand, type BrandDecision } from '@/lib/products/brand-names';
import type { brandPanel } from '@/lib/products/brand-directory';

type Panel=Awaited<ReturnType<typeof brandPanel>>;
const labels:Record<BrandDecision,string>={
  approve:'Approve this name',hide:'Hide this name',restore:'Show this name again',
  merge:'Group two names',separate:'Separate a spelling',
};
const field='min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-3 py-2 font-normal';
const rowClass='min-w-0 rounded-xl border bg-card p-4 text-sm';
const button='min-h-11 rounded-lg border px-3 py-2 text-sm font-semibold';

export function BrandEditor({actor,initial}:{actor:string;initial:Panel}) {
  const [data,setData]=useState(initial);
  const [name,setName]=useState(''),[target,setTarget]=useState(''),[reason,setReason]=useState('');
  const [choice,setChoice]=useState<BrandDecision>('approve'),[search,setSearch]=useState('');
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState('');
  const groups=data.rows.filter(row=>row.reviewed);
  const selected=data.rows.find(row=>brandKey(row.name)===brandKey(name));
  const matches=data.rows.filter(row=>[row.name,...row.aliases].some(value=>brandKey(value).includes(brandKey(search))));
  function select(value:string,decision:BrandDecision='approve'){
    setChoice(decision);setName(value);setTarget('');setReason('');setNotice('');
    document.getElementById('brand-review')?.focus();
  }
  let error='',description='';
  try {
    const next=reviseBrands(groups,choice,name,target);
    const after=visibleBrand(name,next);
    const count=choice==='separate'?'Products using this spelling':(selected?.total??0)+' published products';
    description=(after?count+' will show “'+after+'”.':count+' will have no brand shown.')+
      (choice==='merge'?' Other spellings in this group move too. You can separate them later.':'');
  } catch(issue) { error=issue instanceof Error?issue.message:'Check the names.'; }
  const blocked=!data.enabled?'Brand changes are paused. A Super Admin can resume them in the Control Centre.':
    !name.trim()?'Choose a name from the list or enter a name below.':error|| (reason.trim().length<5?'Add a short reason before saving.':'');
  async function save(){
    const body=retry||JSON.stringify({requestId:crypto.randomUUID(),revision:data.revision,name,decision:choice,target,reason});
    setNotice(''); setBusy(true);
    try{
      const response=await fetch('/api/admin/products/brands',{method:'POST',headers:{'Content-Type':'application/json','X-Hastabazaar-Actor':actor},body});
      const result=await response.json() as Panel & {error?:string};
      if(!response.ok){
        setRetry(response.status>=500?body:'');
        setNotice(result.error??'Check the latest change and try again.');
      }else{
        setRetry('');setData(result);setName('');setTarget('');setReason('');setChoice('approve');
        setNotice('Brand saved. Check the history below.');
      }
    }catch{setRetry(body);setNotice('We could not confirm this change. Retry to check the same request.');}
    finally{setBusy(false);}
  }
  return <div className="min-w-0 space-y-4">
    <p className="max-w-3xl text-sm">Check names from published products. Group different spellings only when they mean the same brand. For example, group “Hill Clay” with “HillClay”. Sellers keep their original answers. Earlier orders stay the same.</p>
    <p className="text-sm" lang="ne">एउटै ब्रान्डका फरक हिज्जे मात्र जोड्नुहोस्। पहिलेका अर्डर बदलिँदैनन्।</p>
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <section aria-label="Published and reviewed names" className={rowClass+' space-y-3'}>
        <h2 className="text-lg font-semibold">Names to check</h2>
        <label className="grid gap-1 font-semibold">Find a brand or spelling
          <input className={field} value={search} onChange={e=>setSearch(e.target.value)}/></label>
        <ul className="max-h-[30rem] divide-y overflow-y-auto">
          {matches.map(row=><li key={row.name} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 wrap-anywhere">
                <strong>{row.name}</strong>
                <p>{row.hidden?'Hidden':row.reviewed?'Approved':'Needs a check'} · {row.total} published</p>
              </div>
              <button type="button" disabled={busy||!!retry} className={button} aria-label={'Review '+row.name}
                onClick={()=>select(row.name,row.hidden?'restore':'approve')}>Review</button>
            </div>
            {row.aliases.map(alias=><button key={alias} type="button" className="block min-h-11 text-left underline wrap-anywhere"
              disabled={busy||!!retry} onClick={()=>select(alias,'separate')}>Separate “{alias}”</button>)}
          </li>)}
        </ul>
        {!matches.length&&<p>No matching names. You can enter a new name.</p>}
      </section>
      <section aria-label="Check a brand" className={rowClass+' space-y-3'}>
        <h2 className="text-lg font-semibold">Check a brand</h2>
        <fieldset disabled={busy||!!retry||!data.enabled} className="min-w-0 space-y-3">
          <label className="grid gap-1 font-semibold">Name to check
            <input className={field} maxLength={maxBrandLength} id="brand-review" value={name} onChange={e=>setName(e.target.value)}/></label>
          <label className="grid gap-1 font-semibold">Change
            <select className={field} value={choice} onChange={e=>setChoice(e.target.value as BrandDecision)}>
              {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select></label>
          {choice==='merge'&&<label className="grid gap-1 font-semibold">Name to keep
            <input list="kept-brands" className={field} maxLength={maxBrandLength} value={target} onChange={e=>setTarget(e.target.value)}/>
            <datalist id="kept-brands">{data.rows.filter(row=>!row.hidden).map(row=><option key={row.name} value={row.name}>{row.name}</option>)}</datalist>
          </label>}
          {description&&<p className="rounded-lg bg-secondary p-3 wrap-anywhere">{description} The shop page and brand filter update on the next visit.</p>}
          <label className="grid gap-1 font-semibold">Why are you making this change?
            <textarea className={field} maxLength={300} rows={2} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        </fieldset>
        {blocked&&!retry&&<p>{blocked}</p>}
        <button type="button" className={button+' bg-primary text-white disabled:opacity-60'} disabled={busy||!!blocked&&!retry}
          onClick={()=>void save()}>{busy?'Saving…':retry?'Retry same change':'Save brand change'}</button>
        <output className="block wrap-anywhere">{notice}</output>
      </section>
    </div>
    <section aria-label="Brand history" className={rowClass}>
      <h2 className="text-lg font-semibold">Recent changes · Nepal time</h2>
      {!data.history.length&&<p>No brand decisions yet.</p>}
      <ol className="divide-y">{data.history.map((item,index)=><li key={index} className="py-3 wrap-anywhere">
        <strong>{labels[item.decision]} · {item.name}{item.target?' → '+item.target:''}</strong>
        <p>{item.reason}</p><p>{item.actor??'Former staff member'} · {taskTime(item.at)}</p>
      </li>)}</ol>
    </section>
  </div>;
}
