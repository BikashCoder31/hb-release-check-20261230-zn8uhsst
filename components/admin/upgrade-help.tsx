'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { StaffUpgradeHelp } from '@/lib/managed-commerce/upgrade-contract';

export function UpgradeHelp({
  actor,
  sellerId,
  help,
}: {
  actor: string;
  sellerId: string;
  help: StaffUpgradeHelp;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const router = useRouter();
  async function send(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(
        '/api/admin/managed-program/' +
          encodeURIComponent(sellerId) +
          '/assistance',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'x-hastabazaar-actor': actor,
          },
          body: JSON.stringify({
            action: 'suggest',
            requestId: crypto.randomUUID(),
            revision: help.revision,
            ...Object.fromEntries(data),
          }),
        },
      );
      const result = (await response.json()) as {
        ok?: boolean;
        simulation?: boolean;
        error?: string;
      };
      if (!response.ok || !result.ok || !result.simulation)
        throw new Error(result.error ?? 'Refresh and check the draft.');
      setMessage(
        'Draft sent. The maker can check the details and send the request.',
      );
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Refresh and check the draft.',
      );
    } finally {
      setBusy(false);
    }
  }
  const field = 'mt-1 block w-full min-w-0 rounded-md border bg-background p-2';
  return (
    <details
      id="upgrade-help"
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4"
    >
      <summary className="cursor-pointer font-semibold">
        Help this maker register · practice only
      </summary>
      <p>
        This maker asked for help. Use sample details only. The maker sees your
        name and checks the draft. Only they can add proofs, agree to the terms
        and submit.
      </p>
      <form
        data-form-id="staff.upgrade-help"
        key={help.revision}
        onSubmit={send}
        className="grid gap-3 sm:grid-cols-2"
      >
        <label className="min-w-0">
          Sample business name
          <input
            className={field}
            name="legalName"
            required
            minLength={2}
            maxLength={191}
            defaultValue={help.draft?.legalName}
          />
        </label>
        <label className="min-w-0">
          Registration office
          <input
            className={field}
            name="registrationAuthority"
            required
            minLength={2}
            maxLength={191}
            defaultValue={help.draft?.registrationAuthority}
          />
        </label>
        <label>
          Tax status
          <select
            className={field}
            name="taxMode"
            defaultValue={help.draft?.taxMode ?? 'PAN'}
          >
            <option value="PAN">Business PAN</option>
            <option value="VAT">VAT</option>
            <option value="BOTH">PAN and VAT</option>
          </select>
        </label>
        <button
          className="min-h-11 self-end rounded-lg border p-2"
          disabled={busy}
        >
          Send draft to maker
        </button>
      </form>
      {message && <output className="block">{message}</output>}
    </details>
  );
}
