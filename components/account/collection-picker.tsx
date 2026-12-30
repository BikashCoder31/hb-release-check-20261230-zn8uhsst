'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { sendJson } from '@/lib/http/client-request';

const control =
  'w-full min-w-0 min-h-11 rounded-lg border bg-white px-2 text-sm';
export function CollectionPicker({
  actor,
  productId,
  savedAt,
  revision,
  label,
  labels,
  enabled,
}: {
  actor: string;
  productId: string;
  savedAt: number;
  revision: string | null;
  label: string;
  labels: string[];
  enabled: boolean;
}) {
  const [target, setTarget] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef<{ label: string | null; requestId: string } | null>(
    null,
  );
  const router = useRouter();
  if (!enabled && !label) return null;
  const options = labels.filter((entry) => entry !== label);
  const destination =
    target === 'new' || !options.length
      ? name.trim()
      : options[Number(target) - 1];
  async function save(next: string | null) {
    if (busy) return;
    setBusy(true);
    setError('');
    if (!retry.current || next !== retry.current.label)
      retry.current = { label: next, requestId: crypto.randomUUID() };
    try {
      await sendJson(
        '/api/account/collections',
        'POST',
        { productId, savedAt, revision, ...retry.current },
        'Refresh your saved items to check this change.',
        actor,
      );
      router.refresh();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Check your saved items and try again.',
      );
      setBusy(false);
    }
  }
  return (
    <details className="min-w-0 text-sm wrap-anywhere">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold underline">
        {label ? 'Edit collection' : 'Add to collection'}
      </summary>
      <div className="grid min-w-0 gap-2">
        {enabled && (
          <>
            {!!options.length && (
              <label className="grid gap-1">
                Collection
                <select
                  className={control}
                  disabled={busy}
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                >
                  <option value="">Choose</option>
                  {options.map((entry, i) => (
                    <option key={entry} value={i + 1}>
                      {entry}
                    </option>
                  ))}
                  <option value="new">New collection</option>
                </select>
              </label>
            )}
            {(!options.length || target === 'new') && (
              <label className="grid gap-1">
                New collection name
                <input
                  className={control}
                  autoComplete="off"
                  maxLength={40}
                  disabled={busy}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
            )}
            <button
              type="button"
              className={control + ' font-semibold disabled:opacity-60'}
              disabled={busy || !destination || destination === label}
              onClick={() => void save(destination)}
            >
              {label ? 'Move item' : 'Add item'}
            </button>
            {!busy && (!destination || destination === label) && (
              <p>
                {destination === label && label
                  ? 'Choose another name.'
                  : 'Pick or name a collection first.'}
              </p>
            )}
          </>
        )}
        {label && (
          <>
            <p>Removing it from this collection keeps it in Saved items.</p>
            <button
              type="button"
              className="min-h-11 underline"
              disabled={busy}
              onClick={() => void save(null)}
            >
              Remove from collection
            </button>
          </>
        )}
        {busy && <output>Updating your list…</output>}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  );
}
