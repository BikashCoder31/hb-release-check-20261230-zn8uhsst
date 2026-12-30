'use client';

import { useRef, useState } from 'react';
import { clearSessionAttempt, getOrCreateSessionAttempt, sessionAttemptKey } from '@/lib/forms/client-attempt';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';

type Source = { productId: string } | { draftId: string; revision: number };

export async function startFromListing(actorId: string, source: Source) {
  const product = 'productId' in source;
  const key = product ? sessionAttemptKey('copy-product', JSON.stringify([actorId, source.productId]))
    : sessionAttemptKey('copy-draft', JSON.stringify([actorId, source.draftId, source.revision]));
  const intent = product ? { action: 'copy', productId: source.productId, expectedRevision: null }
    : { action: 'copyDraft', draftId: source.draftId, expectedRevision: String(source.revision) };
  const response = await fetch('/api/seller/product-intakes/workspace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ACTOR_INTENT_HEADER]: actorId },
    body: JSON.stringify({ ...intent, requestId: getOrCreateSessionAttempt(key) }),
  });
  const data = await response.json() as { id?: string; error?: string };
  if (!response.ok || !data.id) throw new Error(data.error || 'We couldn’t confirm the copy. Try again.');
  clearSessionAttempt(key);
  window.location.assign('/seller/products/new?draftId=' + encodeURIComponent(data.id));
}

export function UseListingTemplate({ actorId, source }: { actorId: string; source: Source }) {
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function copy() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice('');
    try {
      await startFromListing(actorId, source);
    } catch (error) {
      working.current = false;
      setBusy(false);
      setNotice(error instanceof Error ? error.message : 'We couldn’t confirm the copy. Try again.');
    }
  }
  return <div className="min-w-0 max-w-sm space-y-1 py-1 text-sm wrap-anywhere">
    <button type="button" className="min-h-11 rounded-lg border border-[#D7C4A9] bg-white px-3 font-semibold hover:border-[#14213D] disabled:opacity-50"
      disabled={busy} onClick={() => void copy()}>{busy ? 'Copying…' : 'Use as a starting point'}</button>
    <p className="text-xs text-[#46536F]">Start a private draft with these details{'productId' in source ? ' and price' : ''}. Add a new name, photos and stock.</p>
    {notice && <p role="alert" className="text-[#A8232E]">{notice}</p>}
  </div>;
}
