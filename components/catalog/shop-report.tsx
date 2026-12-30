'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { sendJson } from '@/lib/http/client-request';
import { shopConcerns } from '@/lib/sellers/shop-report-options';

const endpoint = '/api/account/shop-reports';
type Access = { actor?: string; signIn?: string; error?: string };

export function ShopReport({ shopId }: { shopId: string }) {
  const [access, setAccess] = useState<Access>();
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef<{ reason: string; requestId: string } | null>(null);

  async function open() {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(
        endpoint + '?shop=' + encodeURIComponent(shopId),
        { cache: 'no-store' },
      );
      setAccess((await response.json()) as Access);
    } catch {
      setAccess({
        error: 'The report could not open. Try again or contact support.',
      });
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (busy || !access?.actor || !reason) return;
    setBusy(true);
    setError('');
    if (retry.current?.reason !== reason)
      retry.current = { reason, requestId: crypto.randomUUID() };
    try {
      await sendJson(
        endpoint,
        'POST',
        { shopId, ...retry.current },
        'We could not confirm your report. Try again.',
        access.actor,
      );
      setSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="report-shop" className="mt-3 max-w-lg scroll-mt-40 text-sm">
      {sent ? (
        <output>
          Thank you. Our team has this report. For help with an order, use Get
          help in your orders.
        </output>
      ) : !access ? (
        <button
          type="button"
          className="min-h-11 font-semibold underline"
          disabled={busy}
          onClick={() => void open()}
        >
          {busy ? 'Checking…' : 'Report this shop'}
        </button>
      ) : (
        <section className="space-y-3 rounded-xl border bg-white p-4">
          <h3 className="text-base font-semibold">Report this shop</h3>
          {access.signIn && (
            <Link
              className="inline-flex min-h-11 items-center underline"
              href={access.signIn}
            >
              Sign in to report this shop
            </Link>
          )}
          {access.actor && (
            <>
              <fieldset disabled={busy}>
                <legend>What should we check?</legend>
                {Object.entries(shopConcerns).map(([key, value]) => (
                  <label
                    key={key}
                    className="flex min-h-11 items-center gap-3 py-1"
                  >
                    <input
                      type="radio"
                      className="size-5 shrink-0"
                      name="concern"
                      value={key}
                      checked={reason === key}
                      onChange={() => setReason(key)}
                    />
                    {value}
                  </label>
                ))}
              </fieldset>
              <p>
                Only staff will see your report. Sending it keeps the shop open
                and leaves your orders as they are.
              </p>
              <button
                type="button"
                className="min-h-11 rounded-xl bg-[#14213D] px-4 font-semibold text-white disabled:opacity-60"
                disabled={busy || !reason}
                onClick={() => void submit()}
              >
                {busy ? 'Sending…' : 'Send report'}
              </button>
              {!reason && <p>Choose a reason first.</p>}
            </>
          )}
          {(access.error || error) && (
            <p role="alert">
              {access.error || error}{' '}
              <Link href="/help" className="underline">
                Get help
              </Link>
            </p>
          )}
          <button
            type="button"
            className="min-h-11 px-3 underline"
            disabled={busy}
            onClick={() => {
              setAccess(undefined);
              setError('');
              setReason('');
            }}
          >
            Cancel
          </button>
        </section>
      )}
    </div>
  );
}
