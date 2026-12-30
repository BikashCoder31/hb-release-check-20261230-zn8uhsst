'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { ShopFollowState } from '@/lib/sellers/shop-following';

const action='inline-flex min-h-11 max-w-full items-center justify-center rounded-xl border border-[#D7C7AD] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-60';
const endpoint='/api/account/following';

export function FollowButton({actor,shopId,state,onChange}:{
  actor:string;shopId:string;state:ShopFollowState;onChange:(next:ShopFollowState)=>void;
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState('');
  async function update(){
    if(busy)return;
    setBusy(true);setError('');
    const body=retry||JSON.stringify({shopId,following:!state.following,revision:state.revision,requestId:crypto.randomUUID()});
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{[ACTOR_INTENT_HEADER]:actor,'Content-Type':'application/json'},body});
      const data=await response.json() as ShopFollowState & {error?:string};
      if(response.ok){
        setRetry('');onChange(data);
      }else{
        setRetry(response.status>=500?body:'');setError(data.error??'Refresh to check your saved shops.');
      }
    }catch{setRetry(body);setError('Your change could not be confirmed. Retry to check the same request.');}
    finally{setBusy(false);}
  }
  return <div className="min-w-0">
    <button className={action} type="button" disabled={busy} onClick={()=>void update()}>
      {busy?'Saving…':retry?'Retry same change':state.following?'Unfollow shop':'Follow shop'}
    </button>
    {error&&<p role="alert" className="mt-2 text-sm wrap-anywhere">{error}</p>}
  </div>;
}

type State=ShopFollowState & {actor?:string;authenticated:boolean;enabled:boolean;signIn?:string};
function ShopFollow({shopId}:{shopId:string}){
  const [state,setState]=useState<State>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    async function read(){
      try{
        const response=await fetch(endpoint+'?shop='+encodeURIComponent(shopId),{cache:'no-store',signal:controller.signal});
        if(!response.ok)throw new Error();
        const data=await response.json() as State;
        if(!controller.signal.aborted)setState(data);
      }catch{if(!controller.signal.aborted)setFailed(true);}
    }
    void read();
    return ()=>controller.abort();
  },[shopId]);
  if(failed)return <Link href="/account/following" className={action}>Check saved shops</Link>;
  if(!state||!state.enabled&&!state.following)return null;
  if(!state.actor)return <Link href={state.signIn??'/account/following'} className={action}>
    {state.authenticated?'Open your account to follow':'Sign in to follow'}
  </Link>;
  return <div className="min-w-0 space-y-2">
    <FollowButton actor={state.actor} shopId={shopId} state={state} onChange={next=>setState({...state,...next})}/>
    <output className="block text-sm">{state.following?<Link className="underline" href="/account/following">Following · See saved shops</Link>:'Only you can see your list.'}</output>
  </div>;
}

function ShareShop({shopId}:{shopId:string}){
  const ref=useRef<HTMLCanvasElement>(null);
  const [url,setUrl]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  async function fetchLink(){
    const response=await fetch('/api/makers/share?shop='+encodeURIComponent(shopId),{cache:'no-store'});
    if(!response.ok)throw new Error();
    const link=await response.json() as {url:string};
    return link.url;
  }
  async function share(copy=false){
    setBusy(true);setNotice('');
    try{
      const link=await fetchLink();
      setUrl(link);
      if(copy){
        try{await navigator.clipboard.writeText(link);setNotice('Shop link copied.');}
        catch{setNotice('Select the shop link and copy it.');}
        return;
      }
      try{
        const qr=await import('qrcode');
        if(ref.current)await qr.toCanvas(ref.current,link,{width:216,margin:4,errorCorrectionLevel:'M'});
      }catch{setNotice('The code could not load. Copy the link instead.');}
    }catch{setUrl('');setNotice('Sharing is unavailable. Visit the shop again later.');}
    finally{setBusy(false);}
  }
  return <div className="min-w-0 space-y-2">
    <button type="button" className={action} disabled={busy} aria-expanded={!!url}
      onClick={()=>{if(url){setUrl('');setNotice('');}else void share();}}>
      {url?'Close sharing':'Share shop'}
    </button>
    <div hidden={!url} className="max-w-72 space-y-2 rounded-xl border bg-white p-3 text-sm">
      <p>Scan to open this shop.</p>
      <canvas ref={ref} className="max-w-full" aria-label="Shop QR code">Shop QR code</canvas>
      <label className="grid gap-1 text-sm">Public shop link
        <input className="min-h-11 min-w-0 rounded-lg border px-2" readOnly value={url} onFocus={e=>e.target.select()}/>
      </label>
      <button className={action} disabled={busy} type="button" onClick={()=>void share(true)}>Copy link</button>
    </div>
    {notice&&<output className="block text-sm">{notice}</output>}
  </div>;
}

export function ShopActions({shopId,follow,share}:{shopId:string;follow:boolean;share:boolean}){
  if(!follow&&!share)return null;
  return <div className="mt-4 flex min-w-0 flex-wrap items-start gap-3">
    {follow&&<ShopFollow key={'follow-'+shopId} shopId={shopId}/>}
    {share&&<ShareShop key={'share-'+shopId} shopId={shopId}/>}
  </div>;
}
