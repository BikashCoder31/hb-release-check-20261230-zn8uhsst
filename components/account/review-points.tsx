'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { clearSessionAttempt, getOrCreateSessionAttempt, sessionAttemptKey } from '@/lib/forms/client-attempt';
import type { ReviewClaimState } from '@/lib/incentives/review-rewards';

const when=(ms:number)=>new Date(ms).toLocaleString('en-GB',{timeZone:'Asia/Kathmandu',dateStyle:'medium',timeStyle:'short'})+' Nepal time';
export function ReviewPoints({actor,reviewId,claim}:{actor:string;reviewId:string;claim:ReviewClaimState}) {
  const [earned,setEarned]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const active=useRef(false);
  async function collect() {
    if (active.current) return;
    active.current=true;
    setBusy(true);
    setMessage('');
    try {
      const key=sessionAttemptKey('review-points',JSON.stringify([actor,reviewId]));
      const response=await fetch('/api/account/rewards/review',{method:'POST',headers:{
        'Content-Type':'application/json',[ACTOR_INTENT_HEADER]:actor,
      },body:JSON.stringify({reviewId,requestId:getOrCreateSessionAttempt(key)})});
      const result=await response.json() as {awardId?:string;awardedPoints?:number;error?:string};
      if (!response.ok || !result.awardId || result.awardedPoints!==claim.points)
        throw new Error(result.error || 'Check Rewards before trying again.');
      clearSessionAttempt(key);
      setEarned(true);
    } catch(error) {
      setMessage(error instanceof Error ? error.message : 'Check Rewards before trying again.');
    } finally {
      active.current=false;
      setBusy(false);
    }
  }
  return <section id={'review-points-'+reviewId} aria-label="Review points" className="my-3 scroll-mt-28 min-w-0 space-y-2 rounded-xl border p-3 text-sm">
    {earned || claim.state==='earned' ? <output>You earned {claim.points} points for this review.</output> :
      claim.state==='closed' ? <p>This offer ended or the purchase no longer qualifies.</p> :
      claim.state==='paused' ? <p>Points are paused or the limit has been reached. Check again before {when(claim.until)}.</p> :
      claim.state==='waiting' ? <p>Check back after the return period ends on {when(claim.after)}.</p> :
      <><p>Claim once before {when(claim.until)} while points last. All ratings earn the same amount.</p>
        <button type="button" disabled={busy} onClick={()=>void collect()} className="min-h-11 rounded-lg bg-[#14213d] px-4 font-semibold text-white">
          {busy?'Checking…':'Claim '+claim.points+' points'}
        </button></>}
    {message && <p role="alert">{message}</p>}
    <Link className="inline-flex min-h-11 items-center px-2 font-semibold underline" href="/account/rewards">Check Rewards</Link>
  </section>;
}
