'use client';

import Image from 'next/image';
import { useState } from 'react';
import type { SavedSizeGuide } from '@/lib/products/size-guide-library';

const button='min-h-11 rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-60';
export function SizeGuideLibrary({actor, blocked, apply}:{
  actor?:string;
  blocked:boolean;
  apply:(source:Pick<SavedSizeGuide,'productId'|'versionId'> & {copyText:boolean;copyChart:boolean})=>Promise<void>;
}){
  const [rows,setRows]=useState<SavedSizeGuide[]>([]);
  const [chosen,setChosen]=useState<SavedSizeGuide>();
  const [search,setSearch]=useState('');
  const [text,setText]=useState(false), [photo,setPhoto]=useState(false);
  const [busy,setBusy]=useState(false), [notice,setNotice]=useState('');
  async function load(){
    setBusy(true); setChosen(undefined); setRows([]); setNotice('');
    try{
      const response=await fetch('/api/seller/product-intakes/workspace?guides='+encodeURIComponent(search.trim()),
        {cache:'no-store',headers:actor?{'X-Hastabazaar-Actor':actor}:{}});
      const data=await response.json() as {guides?:SavedSizeGuide[];error?:string};
      if(!response.ok||!data.guides) throw new Error(data.error||'Try again.');
      setRows(data.guides.slice(0,30));
      setNotice(!data.guides.length?'No matching guides. Add sizes below or try another product name.':
        data.guides.length>30?'Showing 30 guides. Type more of the product name to narrow the list.':'');
    }catch(error){setNotice(error instanceof Error?error.message:'Please try again.');}
    finally{setBusy(false);}
  }
  return <details className="min-w-0 rounded-xl border border-[#E4DACA] p-3 text-sm">
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">Use a size guide from my shop</summary>
    <p>Choose a published product. You can change your copy without changing the original.</p>
    <div className="mt-3 flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 flex-1 gap-1 font-medium">Product name (optional)
        <input className="min-h-11 min-w-0 rounded-xl border p-2" maxLength={100} value={search} disabled={busy}
          onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void load();}}}/>
      </label>
      <button type="button" className={button} disabled={busy} onClick={()=>void load()}>{busy?'Checking…':'Find guides'}</button>
    </div>
    {notice&&<output className="mt-2 block">{notice}</output>}
    {!!rows.length&&<label className="mt-3 grid min-w-0 gap-1 font-medium">Approved guide
      <select className="min-h-11 min-w-0 rounded-xl border p-2" value={chosen?.versionId??''}
        onChange={e=>{
          const item=rows.find(row=>row.versionId===e.target.value);
          setChosen(item);setText(!!(item?.guide||item?.dimensions));setPhoto(!!item?.chartId);
        }}>
        <option value="">Choose a product</option>
        {rows.map(row=><option key={row.versionId} value={row.versionId}>{row.name}</option>)}
      </select>
    </label>}
    {chosen&&<div className="mt-3 space-y-3">
      {(chosen.guide||chosen.dimensions)&&<label className="block">
        <span className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={text}
          onChange={e=>setText(e.target.checked)}/>Copy written sizes</span>
        <span className="block whitespace-pre-line wrap-anywhere">{[chosen.guide,chosen.dimensions].filter(Boolean).join('\n')}</span>
      </label>}
      {chosen.chartId&&<label className="block">
        <span className="flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={photo}
          onChange={e=>setPhoto(e.target.checked)}/>Copy chart photo</span>
        <Image data-media-mode="contain" src={'/api/seller/product-intakes/media/'+encodeURIComponent(chosen.chartId)} unoptimized alt={'Size chart from '+chosen.name}
          width={640} height={480} className="max-h-48 w-full object-contain"/>
      </label>}
      <p>Selected details replace the matching fields in this draft. Check that the sizes fit this item. Prices, choices and stock stay the same.</p>
      {blocked?<p>Finish the current save or upload first.</p>:!text&&!photo?<p>Choose what you want to copy.</p>:null}
      <button type="button" className={button+' bg-[#14213d] text-white'} disabled={busy||blocked||(!text&&!photo)}
        onClick={async()=>{
          setBusy(true);
          try { await apply({productId:chosen.productId,versionId:chosen.versionId,copyText:text,copyChart:photo}); }
          finally { setBusy(false); }
        }}>Save guide to this draft</button>
    </div>}
  </details>;
}
