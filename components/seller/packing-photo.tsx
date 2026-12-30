'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';

export function PackingPhoto({
  actorId,
  orderId,
  itemId,
  name,
  saved,
  available,
}: {
  actorId: string;
  orderId: string;
  itemId: string;
  name: string;
  saved: boolean;
  available: boolean;
}) {
  const [upload, setUpload] = useState<{
    requestId: string;
    file: File;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const router = useRouter();
  const scope = useOwnedFormScope(JSON.stringify([actorId, orderId, itemId]));
  async function save() {
    if (!upload || busy || !scope.isCurrent()) return;
    setBusy(true);
    setMessage('');
    try {
      const data = new FormData();
      data.set('requestId', upload.requestId);
      data.set('orderItemId', itemId);
      data.set('file', upload.file);
      const response = await fetch(
        '/api/seller/orders/' +
          encodeURIComponent(orderId) +
          '/dispatch-evidence',
        {
          method: 'POST',
          headers: { [ACTOR_INTENT_HEADER]: actorId },
          body: data,
          cache: 'no-store',
        },
      );
      const result = (await response.json()) as { error?: string; id?: string };
      if (!scope.isCurrent()) return;
      if (!response.ok || !result.id) {
        setMessage(result.error ?? 'Check the order and try again.');
        return;
      }
      setMessage('Photo saved. Checking your order…');
      setUpload(null);
      router.refresh();
    } catch {
      if (scope.isCurrent())
        setMessage('We could not check the upload. Try the same photo again.');
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  }
  return (
    <div className="min-w-0 space-y-2 rounded-xl border bg-white p-3 text-sm [overflow-wrap:anywhere]">
      <p className="font-semibold">Packing photo · {name}</p>
      {saved ? (
        <p>Private photo saved.</p>
      ) : !available ? (
        <p>
          Photo storage needs a check. Ask Hastabazaar for help before marking
          this item ready.
        </p>
      ) : (
        <>
          <p>
            Show the item and its wrapping in one photo. Keep faces, names and
            addresses out. Only staff who check a return can open this photo.
          </p>
          <label className="block">
            Choose a photo (JPG, PNG or WebP, up to 5 MB)
            <input
              className="block min-h-11 w-full min-w-0 py-2"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                setMessage('');
                setUpload(
                  file ? { requestId: crypto.randomUUID(), file } : null,
                );
              }}
            />
          </label>
          <button
            type="button"
            className="min-h-11 rounded-lg border px-3 font-semibold disabled:opacity-60"
            onClick={() => void save()}
            disabled={!upload || busy}
          >
            {busy ? 'Saving…' : 'Save private photo'}
          </button>
          <output className="block">{message}</output>
        </>
      )}
    </div>
  );
}
