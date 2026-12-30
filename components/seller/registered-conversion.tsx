'use client';
import { useRef, useState, type SyntheticEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  incentiveDate,
  moneyInput,
  parseNepalDateTime,
} from '@/lib/incentives/presentation';
import { askBeforeChange } from '@/components/ui/ask-before-change';
import { digestMultipartRequest } from '@/lib/forms/client-submission';
import { validateSellerDocument } from '@/lib/sellers/application';
import type { ConversionPanel } from '@/lib/managed-commerce/conversion';
import { ConversionEvidence } from './conversion-evidence';

const titles = {
  evidence: 'Business documents sent',
  verifyEvidence: 'Business documents verified',
  redoEvidence: 'Document changes requested',
  grant: 'Helper invited',
  note: 'Helper sent a note',
  revoke: 'Help stopped',
  submit: 'Waiting for Super Admin',
  correct: 'Changes requested',
  schedule: 'Approved for a later date',
  cancel: 'Request cancelled',
  reject: 'Request declined',
  fee_hold: 'Approved but payment is on hold',
  applied: 'Registered seller account active',
};
const documentQuestions = {
  uploadEvidence:
    'Send these private files to a Super Admin? This step leaves your shop and bank account unchanged. You will sign separately after review.',
  verifyEvidence:
    'Confirm the documents match the same owner and bank account? The maker still needs to sign and send a request for approval.',
  redoEvidence:
    'Send your note to the maker? They can correct the details or replace a file and send them back for review.',
};
const button =
  'min-h-11 rounded-lg border px-4 py-2 font-semibold disabled:opacity-60';
const main = button + ' bg-primary text-primary-foreground';
const field =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border bg-background p-2';
export function RegisteredConversion({
  actor,
  sellerId,
  initial,
  audience,
}: {
  actor: string;
  sellerId: string;
  initial: ConversionPanel;
  audience: 'owner' | 'admin' | 'super_admin';
}) {
  const attempt = useRef<{ fields: string; id: string } | null>(null);
  const [panel, setPanel] = useState<ConversionPanel | null>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [paidStart, setPaidStart] = useState('');
  const [editing, setEditing] = useState(false);
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>(
    { key: initial.key, ids: new Set() },
  );
  const router = useRouter();
  if (!panel)
    return <output>Decision saved. The maker can read the result.</output>;
  const p = panel;
  const { status, quote, issues, agreement, helperName, enabled } = p;
  const waiting = status === 'submit',
    scheduled = status === 'schedule',
    correct = status === 'correct',
    hold = status === 'fee_hold',
    finished = status === 'applied';
  const owner = audience === 'owner',
    helper = p.assisting;
  const open = waiting || scheduled || correct || hold;
  const plannedPayment = scheduled && quote.due > 0;
  const documentsWaiting = p.evidence?.stage === 'waiting';
  const documentRequest = p.evidence?.hasSubmission;
  const ready =
    !issues.length && (!p.evidence || p.evidence.stage === 'verified');
  const checked = selection.key === p.key ? selection.ids : new Set<string>();
  const pages = Math.ceil(p.listings.length / 10);
  const current = Math.min(page, Math.max(0, pages - 1));
  const missing = p.listings.findIndex((item) => !checked.has(item.id));
  async function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const action = (
      (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    )?.value;
    if (!action) return;
    const data = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      const rawTime = data.get('effective');
      const effective =
        (action === 'approve' || action === 'schedule') &&
        typeof rawTime === 'string' &&
        rawTime
          ? parseNepalDateTime(rawTime)
          : null;
      const fee = quote.due
        ? effective
          ? 'Plan the switch for ' +
            incentiveDate(effective) +
            ' Nepal time? We will check the same credit again and match it only when the shop switches.'
          : hold || plannedPayment
            ? 'Match the full verified bank credit and activate this registered shop? No new money will move.'
            : 'Approval holds the request until Finance can match the fee. No money moves now.'
        : effective
          ? 'The switch is planned for ' +
            incentiveDate(effective) +
            ' Nepal time.'
          : 'Approval switches the same shop to registered selling.';
      if (Object.hasOwn(documentQuestions, action)) {
        const message =
          documentQuestions[action as keyof typeof documentQuestions];
        if (!(await askBeforeChange(message, 'Confirm decision'))) return;
      } else if (
        ['approve', 'apply', 'schedule', 'submit', 'cancel', 'reject'].includes(
          action,
        )
      ) {
        const question =
          action === 'cancel'
            ? hold || plannedPayment
              ? 'Cancel this request? Your shop stays the same. Finance must review any bank credit separately. Cancelling does not return money.'
              : 'Cancel this request? The shop stays as it is.'
            : action === 'reject'
              ? 'Decline this request? The shop stays as it is.'
              : fee +
                ' Earlier orders keep their original invoices and settlements.';
        if (!(await askBeforeChange(question, 'Confirm decision'))) return;
      }
      const extra =
        action === 'submit'
          ? {
              sameOwner: data.has('sameOwner'),
              accepted: data.has('accepted'),
              context: agreement?.context,
            }
          : action === 'grant'
            ? { helperId: data.get('helperId') }
            : action === 'approve'
              ? {
                  verified: data.has('verified'),
                  products: p.listings
                    .filter((item) => checked.has(item.id))
                    .map((item) => item.id),
                  note: data.get('note'),
                  effective,
                }
              : action === 'verifyEvidence'
                ? { note: data.get('note'), verified: data.has('verified') }
                : action === 'schedule'
                  ? { effective }
                  : ['correct', 'reject', 'note', 'redoEvidence'].includes(
                        action,
                      )
                    ? { note: data.get('note') }
                    : {};
      const path = owner
        ? '/api/seller-applications/transition/conversion'
        : '/api/admin/managed-program/' +
          encodeURIComponent(sellerId) +
          '/conversion';
      const payload = { action, ...extra, key: p.key, revision: p.revision };
      const upload = action === 'uploadEvidence';
      if (upload) {
        for (const value of data.values()) {
          if (!(value instanceof File) || (!value.name && !value.size))
            continue;
          const problem = validateSellerDocument(value);
          if (problem) throw new Error(problem);
        }
        data.set('key', p.key);
        data.set('revision', p.revision ?? '');
      }
      const fields = JSON.stringify([
        actor,
        sellerId,
        audience,
        upload ? await digestMultipartRequest(data) : payload,
      ]);
      if (attempt.current?.fields !== fields)
        attempt.current = { fields, id: crypto.randomUUID() };
      const requestId = attempt.current.id;
      if (upload) data.set('requestId', requestId);
      const response = await fetch(upload ? path + '/evidence' : path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          ...(!upload && { 'Content-Type': 'application/json' }),
          'x-hastabazaar-shop': sellerId,
          'x-hastabazaar-actor': actor,
        },
        body: upload ? data : JSON.stringify({ ...payload, requestId }),
      });
      const result = (await response.json()) as {
        ok?: boolean;
        error?: string;
        simulation?: boolean;
        result: ConversionPanel | null;
      };
      if (!response.ok || !result.ok || result.simulation !== false)
        throw new Error(result.error ?? 'Reload before trying again.');
      attempt.current = null;
      setPaidStart('');
      setEditing(false);
      setPage(0);
      setPanel(result.result);
      router.refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Reload to check what was saved.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      id="registered-conversion"
      className="min-w-0 space-y-3 rounded-2xl border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <h3 className="font-heading text-xl">Register this shop</h3>
      {status &&
        !(documentRequest && (status === 'cancel' || status === 'reject')) && (
          <p className="font-semibold">
            {titles[status]}{' '}
            {p.effective
              ? '· ' + incentiveDate(p.effective) + ' Nepal time'
              : ''}
          </p>
        )}
      {!helper && (
        <>
          <p>
            {p.legalName}{' '}
            {p.taxMode === 'BOTH'
              ? '· PAN and VAT'
              : p.taxMode && p.taxMode !== 'NONE'
                ? '· ' + p.taxMode
                : ''}
          </p>
          <p>
            The same account, bank, stock, drafts, shop link and reviews stay in
            place. Past orders keep their invoices and payment terms. New orders
            use the registered business.
          </p>
          <p className="font-semibold">
            {quote.path === 'self' ? 'Self-service' : 'Staff help'} ·{' '}
            {quote.waived
              ? 'Fee waived'
              : quote.due
                ? 'NPR ' + moneyInput(quote.due)
                : 'Free'}
          </p>
          {p.payment && (
            <div className="space-y-2 rounded-lg border p-3">
              <p>{p.payment.message}</p>
              {p.payment.reference && (
                <p>
                  Payment reference · <strong>{p.payment.reference}</strong>
                </p>
              )}
              {hold && owner && enabled && ready && p.payment.account && (
                <div>
                  <p>
                    Pay NPR {moneyInput(quote.due)} once to{' '}
                    {p.payment.account.holder}.
                  </p>
                  <p>
                    {p.payment.account.bank} · {p.payment.account.branch}
                  </p>
                  <p>Account number · {p.payment.account.accountNumber}</p>
                </div>
              )}
              {hold && !ready && (
                <p>
                  Wait for staff to check this request before sending any money.
                </p>
              )}
              {(hold || plannedPayment) && p.payment.payer && (
                <p>
                  Match the reference and owner ID {p.payment.payer} to the bank
                  record.{' '}
                  {p.payment.stage === 'waiting' &&
                    'You can record the payment even if you approved the request. '}
                  <Link
                    className="underline"
                    href="/admin/payments?view=incoming"
                  >
                    Check company receipts
                  </Link>
                </p>
              )}
              {hold && p.payment.stage === 'blocked' && (
                <p>
                  If any money was sent, ask Finance to check it first. To use a
                  new waiver, the owner can cancel an unpaid request and start
                  again after Super Admin sets it.
                </p>
              )}
              {(hold || plannedPayment) && (
                <button
                  type="button"
                  className={button}
                  onClick={() => window.location.reload()}
                >
                  Refresh payment check
                </button>
              )}
            </div>
          )}
          {!enabled && !finished && (
            <p>
              New requests and activation are paused. Previous agreements and
              fee quotes stay saved.
            </p>
          )}
          {helperName && <p>Chosen helper · {helperName}</p>}
          {p.note && <p>{p.note}</p>}
          {p.evidence && (
            <ConversionEvidence
              key={owner ? p.evidence.stage : p.key}
              panel={p}
              actor={actor}
              sellerId={sellerId}
              owner={owner}
              editing={editing}
              setEditing={setEditing}
              busy={busy}
              save={save}
            />
          )}
          {!!issues.length && (
            <details
              open={
                p.evidence?.stage === 'verified' ||
                (!p.evidence?.canUpload && !documentsWaiting)
              }
            >
              <summary className="cursor-pointer underline">
                Checks before the shop can switch
              </summary>
              <ul className="list-disc space-y-1 pl-5">
                {issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
              {owner && (
                <p>
                  <Link className="underline" href="/seller/registration">
                    Check saved documents
                  </Link>{' '}
                  ·{' '}
                  <Link className="underline" href="/seller/finance">
                    Check bank details
                  </Link>{' '}
                  ·{' '}
                  <Link className="underline" href="/contact-us">
                    Ask support about a missing record
                  </Link>
                </p>
              )}
            </details>
          )}
          {agreement && (
            <details>
              <summary className="cursor-pointer underline">
                Seller agreement · {agreement.basisPoints / 100}% commission
              </summary>
              <div className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap">
                {agreement.document}
              </div>
            </details>
          )}
        </>
      )}
      {owner && !open && !finished && enabled && !p.assistanceEnabled && (
        <p>
          Staff help is paused. You can still send your request yourself.
          {helperName &&
            ' Remove help before sending to use the self-service fee.'}
        </p>
      )}
      {helper && p.note && <p>{p.note}</p>}
      {owner && !finished && (
        <form
          data-form-id="seller.conversion"
          onSubmit={save}
          key={p.revision}
          className="space-y-3"
        >
          {!open &&
            !documentsWaiting &&
            p.assistanceEnabled &&
            p.helpers.length > 0 &&
            !helperName && (
              <details>
                <summary className="cursor-pointer underline">
                  Ask a staff member for help
                </summary>
                <p>
                  The helper can send a preparation note. Only you can agree and
                  submit. After a note, the fee is{' '}
                  {p.assistedDue ? 'NPR ' + moneyInput(p.assistedDue) : 'zero'}.
                  Remove help before sending to keep the self-service fee.
                </p>
                <select
                  name="helperId"
                  className={field}
                  aria-label="Choose a helper"
                >
                  {p.helpers.map((h) => (
                    <option value={h.id} key={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  value="grant"
                  formNoValidate
                  className={button}
                  disabled={busy}
                >
                  Invite helper
                </button>
              </details>
            )}
          {helperName && !open && (
            <button
              type="submit"
              value="revoke"
              formNoValidate
              className={button}
              disabled={busy}
            >
              Remove help
            </button>
          )}
          {((!open && enabled) || correct) &&
            ready &&
            agreement &&
            !editing && (
              <>
                <label className="block">
                  <input type="checkbox" required name="sameOwner" /> I own this
                  business or have authority to act for it. The verified account
                  belongs to the same person or business.
                </label>
                <label className="block">
                  <input type="checkbox" required name="accepted" /> I
                  personally accept the seller agreement and the fee above.
                </label>
                <button
                  type="submit"
                  value="submit"
                  className={main}
                  disabled={busy}
                >
                  {correct
                    ? 'Send corrected request'
                    : 'Send registration request'}
                </button>
              </>
            )}
          {(open || documentRequest) && (
            <button
              type="submit"
              value="cancel"
              formNoValidate
              className={button}
              disabled={busy}
            >
              Cancel request
            </button>
          )}
        </form>
      )}
      {!owner &&
        !finished &&
        !documentsWaiting &&
        ((helper && p.assistanceEnabled) ||
          waiting ||
          scheduled ||
          (hold && p.payment?.canApply && ready && enabled)) && (
          <form
            data-form-id="staff.conversion"
            onSubmit={save}
            key={p.revision}
            className="space-y-3"
          >
            {hold ? (
              <>
                <label className="block">
                  Start in Nepal time · leave blank to match the credit and
                  switch now
                  <input
                    className={field}
                    type="datetime-local"
                    name="effective"
                    value={paidStart}
                    onChange={(e) => setPaidStart(e.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  value={paidStart ? 'schedule' : 'apply'}
                  disabled={busy}
                  className={main}
                >
                  {paidStart
                    ? 'Schedule activation'
                    : 'Match credit and activate'}
                </button>
              </>
            ) : (
              <>
                {!plannedPayment && (
                  <label className="block">
                    Note for the maker · no private numbers
                    <input
                      className={field}
                      name="note"
                      minLength={8}
                      maxLength={500}
                      required
                    />
                  </label>
                )}
                {helper ? (
                  <button
                    type="submit"
                    value="note"
                    className={main}
                    disabled={busy || !enabled}
                  >
                    Send preparation note
                  </button>
                ) : (
                  <>
                    {waiting && enabled && ready && (
                      <>
                        <label className="block">
                          <input type="checkbox" required name="verified" /> I
                          verified current registration, business PAN, VAT if
                          needed, signing authority and the same receiving
                          account.
                        </label>
                        {p.listings.length > 0 && (
                          <p aria-live="polite">
                            Checked {checked.size} of {p.listings.length}{' '}
                            listings · Page {current + 1} of {pages}
                          </p>
                        )}
                        {p.listings
                          .slice(current * 10, current * 10 + 10)
                          .map((product) => (
                            <label key={product.id} className="block">
                              <input
                                type="checkbox"
                                checked={checked.has(product.id)}
                                onChange={(event) => {
                                  const ids = new Set(checked);
                                  if (event.target.checked) ids.add(product.id);
                                  else ids.delete(product.id);
                                  setSelection({ key: p.key, ids });
                                }}
                                name="products"
                                value={product.id}
                              />{' '}
                              I checked price, invoice issuer and tax for{' '}
                              <Link
                                href={
                                  '/admin/products/' +
                                  encodeURIComponent(product.id)
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline"
                              >
                                {product.name}
                              </Link>{' '}
                              · NPR {moneyInput(product.price)}
                            </label>
                          ))}
                        {pages > 1 && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={button}
                              disabled={!current || busy}
                              onClick={() => setPage(current - 1)}
                            >
                              Previous listings
                            </button>
                            <button
                              type="button"
                              className={button}
                              disabled={current === pages - 1 || busy}
                              onClick={() => setPage(current + 1)}
                            >
                              Next listings
                            </button>
                            {missing >= 0 &&
                              Math.floor(missing / 10) !== current && (
                                <button
                                  type="button"
                                  className={button}
                                  onClick={() =>
                                    setPage(Math.floor(missing / 10))
                                  }
                                >
                                  First unchecked listing
                                </button>
                              )}
                          </div>
                        )}
                        {!quote.due && (
                          <label className="block">
                            Start in Nepal time · leave blank to start on
                            approval
                            <input
                              className={field}
                              type="datetime-local"
                              name="effective"
                            />
                          </label>
                        )}
                        {quote.due > 0 && (
                          <p>
                            Approve first. Once Finance checks the fee, you can
                            switch the shop now or choose a later time.
                          </p>
                        )}
                        {missing >= 0 && (
                          <p>
                            Check every affected listing on all pages before
                            approval.
                          </p>
                        )}
                        <button
                          className={main}
                          value="approve"
                          type="submit"
                          disabled={busy || missing >= 0}
                        >
                          {quote.due
                            ? 'Approve and hold'
                            : 'Approve registration'}
                        </button>
                      </>
                    )}
                    {scheduled &&
                      enabled &&
                      ready &&
                      (!p.scheduledReviewer || !p.scheduleDue) && (
                        <p>
                          {!p.scheduledReviewer
                            ? 'Only the Super Admin who approved this date can apply it manually.'
                            : 'The scheduled time has not arrived. Reopen this shop after the planned time to check the switch.'}
                        </p>
                      )}
                    {scheduled &&
                      enabled &&
                      ready &&
                      p.scheduledReviewer &&
                      (!plannedPayment || p.payment?.canApply) &&
                      p.scheduleDue && (
                        <button
                          type="submit"
                          value="apply"
                          formNoValidate
                          disabled={busy}
                          className={button}
                        >
                          Apply if due
                        </button>
                      )}
                    {!plannedPayment && (
                      <>
                        <button
                          type="submit"
                          value="correct"
                          formNoValidate
                          className={button}
                          disabled={busy}
                        >
                          Ask for corrections
                        </button>
                        <button
                          type="submit"
                          value="reject"
                          formNoValidate
                          className={button}
                          disabled={busy}
                        >
                          Decline request
                        </button>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </form>
        )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </p>
      )}
      {p.history.length > 0 && (
        <details>
          <summary className="cursor-pointer underline">
            Last 25 steps · Nepal time
          </summary>
          {p.history.map((item) => (
            <p key={item.at}>
              {incentiveDate(item.at)} · {titles[item.status]} · NPR{' '}
              {moneyInput(item.due)} {item.note}
              {item.status === 'schedule' && item.effective
                ? ' · Planned for ' + incentiveDate(item.effective)
                : ''}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
