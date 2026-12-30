'use client';
import { useState } from 'react';
import { askBeforeChange } from '@/components/ui/ask-before-change';
import type {
  OwnerUpgradeOptions,
  UpgradeDraft,
  UpgradeQuote,
} from '@/lib/managed-commerce/upgrade-contract';

type OpenRequest = {
  id: string;
  version: number;
  status: string;
  quote?: UpgradeQuote | null;
  paid?: number;
};
type Props = {
  ownerId: string;
  sellerId: string;
  open?: OpenRequest;
  options?: OwnerUpgradeOptions | null;
  requestsOpen: boolean;
  disabled: boolean;
  refresh: () => void;
  copy: (draft: UpgradeDraft) => void;
};
const money = (amount: number) =>
  amount ? 'NPR ' + (amount / 100).toFixed(2) : 'Free';
const button =
  'min-h-11 rounded-lg border bg-background px-3 py-2 font-medium disabled:opacity-50';
export function UpgradeActions({
  ownerId,
  sellerId,
  open,
  options,
  requestsOpen,
  disabled,
  refresh,
  copy,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const help = options?.help;
  const blocked = busy || disabled;
  async function act(
    details: Record<string, unknown>,
    label: string,
    explanation: string,
  ) {
    if (blocked || !(await askBeforeChange(explanation, label))) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(
        '/api/seller-applications/transition/actions',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'x-hastabazaar-actor': ownerId,
            'x-hastabazaar-shop': sellerId,
          },
          body: JSON.stringify({ ...details, requestId: crypto.randomUUID() }),
        },
      );
      const result = (await response.json()) as {
        ok?: boolean;
        simulation?: boolean;
        error?: string;
      };
      if (!response.ok || !result.ok || !result.simulation)
        throw new Error(result.error ?? 'Refresh and check your request.');
      setMessage(
        details.action === 'grant'
          ? 'Staff help is on.'
          : details.action === 'revoke'
            ? 'Staff help is off.'
            : details.action === 'cancel'
              ? 'Practice request cancelled.'
              : 'Practice payment saved. No money moved.',
      );
      refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : 'Refresh and check the latest result.',
      );
    } finally {
      setBusy(false);
    }
  }
  const due = open?.status === 'scheduled' && !open.paid ? open.quote?.due : 0;
  return (
    <div className="space-y-3 text-sm">
      {open ? (
        <div className="space-y-3">
          {due ? (
            <div className="space-y-2">
              <p>
                Approved. Practise paying the agreed fee before the change can
                take effect. No money moves.
              </p>
              <button
                className={button}
                disabled={blocked}
                onClick={() =>
                  void act(
                    {
                      action: 'simulate',
                      applicationId: open.id,
                      version: open.version,
                      amount: due,
                    },
                    'Record practice payment',
                    'This records ' +
                      money(due) +
                      ' in your practice history. Your request can then take effect after its final checks. No money moves.',
                  )
                }
                type="button"
              >
                Practise paying {money(due)}
              </button>
            </div>
          ) : null}
          <button
            type="button"
            disabled={blocked}
            className="min-h-11 underline"
            onClick={() =>
              void act(
                {
                  action: 'cancel',
                  applicationId: open.id,
                  version: open.version,
                },
                'Cancel practice request',
                'This stops the switch to a registered seller. Your shop, orders and request history stay saved. You can start again when requests are open.',
              )
            }
          >
            Cancel practice request
          </button>
        </div>
      ) : help?.granted ? (
        <div className="space-y-3 rounded-lg border p-3">
          <p>
            {help.name} can help with this draft. You can turn help off before
            sending your request.
          </p>
          {help.draft ? (
            <div className="space-y-2">
              <p className="break-words">
                Suggested details · {help.draft.legalName} ·{' '}
                {help.draft.registrationAuthority} · {help.draft.taxMode}
              </p>
              <button
                className={button}
                type="button"
                disabled={blocked || !requestsOpen}
                onClick={() => {
                  if (help.draft) copy(help.draft);
                }}
              >
                Use these details
              </button>
              <p>
                Keeping help on uses the staff fee of{' '}
                {money(help.assistedPrice)}. Check the name, office and tax
                choice before you send.
              </p>
            </div>
          ) : (
            <p>
              {help.available && requestsOpen
                ? 'Waiting for a draft. You can still send the request yourself.'
                : 'New staff edits are paused.'}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={button}
              disabled={blocked}
              onClick={refresh}
            >
              Check for a draft
            </button>
            <button
              type="button"
              className="min-h-11 underline"
              disabled={blocked}
              onClick={() =>
                void act(
                  { action: 'revoke', revision: help.revision },
                  'Turn off staff help',
                  'The reviewer can no longer edit this draft. The self-service fee is ' +
                    money(help.selfPrice) +
                    '. Check any details you copied before sending.',
                )
              }
            >
              Turn off staff help
            </button>
          </div>
        </div>
      ) : help && requestsOpen && help.available ? (
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer font-semibold">
            Ask a reviewer for help
          </summary>
          <p className="my-2">
            A reviewer can suggest a sample business name, registration office
            and tax choice. Only you add private files, agree and submit. You
            may turn help off at any time before sending.
          </p>
          <p>
            Self-service · {money(help.selfPrice)}. With a staff draft ·{' '}
            {money(help.assistedPrice)}. You will see the price before sending.
          </p>
          {help.reviewers?.length ? (
            <form
              data-form-id="seller.upgrade-actions"
              className="mt-3 space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                const helperId = new FormData(event.currentTarget).get(
                  'helperId',
                );
                const reviewer = help.reviewers?.find(
                  (person) => person.id === helperId,
                );
                if (reviewer)
                  void act(
                    { action: 'grant', revision: help.revision, helperId },
                    'Allow staff help',
                    'Let ' +
                      reviewer.name +
                      ' suggest details for this one practice request. Check back here for their draft.',
                  );
              }}
            >
              <label className="block">
                Shop reviewer
                <select
                  required
                  name="helperId"
                  className="mt-1 block min-h-11 w-full rounded-md border bg-background p-2"
                  defaultValue=""
                >
                  <option value="">Choose a reviewer</option>
                  {help.reviewers.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </select>
              </label>
              <button className={button} disabled={blocked}>
                Allow staff help
              </button>
            </form>
          ) : (
            <p>
              No reviewer is available. You can fill in your own details below.
            </p>
          )}
        </details>
      ) : null}
      {message && <output className="block">{message}</output>}
    </div>
  );
}
