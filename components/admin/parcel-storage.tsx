'use client';

import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { createPortal } from 'react-dom';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { PrintDocumentButton } from '@/components/commerce/print-document-button';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { CustodyWorkspace } from '@/lib/orders/parcel-custody';

type Bin = CustodyWorkspace['bins'][number];
type Receipt = CustodyWorkspace['history'][number];
type Ready = CustodyWorkspace['ready'][number];
type Stored = CustodyWorkspace['current'][number];
type Choice =
  | { action: 'location'; row?: Bin }
  | { action: 'receive'; row: Ready }
  | { action: 'move' | 'release'; row: Stored };
const title = {
  location: 'Save bin',
  receive: 'Store parcel',
  move: 'Move parcel',
  release: 'Release parcel',
};
const past = {
  location: 'Bin saved',
  receive: 'Stored',
  move: 'Moved',
  release: 'Released',
};
const panel =
  'min-w-0 scroll-mt-24 space-y-4 rounded-2xl border bg-white p-4 sm:p-6';
const rowClass =
  'flex min-w-0 flex-wrap items-center justify-between gap-3 border-t py-3';
const solid =
  'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#14213D] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';
const action =
  'inline-flex min-h-11 items-center justify-center rounded-lg border bg-white px-4 py-2 text-sm font-semibold';
const input =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[#a5a299] bg-white px-3 text-base font-normal';
const format = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kathmandu',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const binName = (bin: Bin) => bin.site + ' · ' + bin.bin;

function ReceiptCopy({ row }: { row: Receipt }) {
  return (
    <article className="space-y-2 break-inside-avoid p-4 text-black [overflow-wrap:anywhere]">
      <h3 className="text-lg font-bold">Hastabazaar · Parcel storage</h3>
      <p>
        {format.format(row.at)} Nepal time · {row.actor}
      </p>
      {row.orderNumber && (
        <p className="font-semibold">
          {row.orderNumber} · {row.shop}
        </p>
      )}
      <p>
        {past[row.action]} ·{' '}
        {row.from && row.from !== row.place ? row.from + ' → ' : ''}
        {row.place}
      </p>
      <p>{row.reference}</p>
      <p className="text-xs">Receipt {row.id}</p>
      <p className="text-sm">
        This records storage only. Stock, payment and ownership stay the same.
      </p>
    </article>
  );
}

function StorageEditor({
  actorId,
  choice,
  data,
  close,
}: {
  actorId: string;
  choice: Choice;
  data: CustodyWorkspace;
  close: () => void;
}) {
  const owner = useOwnedFormScope(actorId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState<{ params: string; id: string } | null>(
    null,
  );
  const location = choice.action === 'location' ? choice.row : undefined;
  const available = data.bins.filter(
    (bin) =>
      bin.enabled &&
      (choice.action !== 'move' || bin.id !== choice.row.placeId),
  );
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const payload =
      choice.action === 'location'
        ? {
            action: choice.action,
            expected: data.revision,
            placeId: choice.row?.id ?? null,
            site: fields.get('site'),
            bin: fields.get('bin'),
            enabled: fields.has('enabled'),
          }
        : {
            action: choice.action,
            expected:
              choice.action === 'release'
                ? choice.row.receipt
                : choice.row.revision,
            jobId: choice.row.jobId,
            receipt: choice.action === 'receive' ? null : choice.row.receipt,
            reference: fields.get('reference'),
            ...(choice.action === 'release'
              ? {}
              : { placeId: fields.get('placeId') }),
          };
    const params = JSON.stringify(payload);
    const id = attempt?.params === params ? attempt.id : crypto.randomUUID();
    setAttempt({ params, id });
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/admin/orders/custody', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ACTOR_INTENT_HEADER]: actorId,
        },
        body: JSON.stringify({
          ...payload,
          requestId: id,
          confirmed: fields.has('confirmed'),
        }),
      });
      const saved = (await res.json()) as {
        receipt?: { id: string };
        error?: string;
      };
      if (!owner.isCurrent()) return;
      if (!res.ok || !saved.receipt?.id) {
        setError(saved.error ?? 'Refresh to check the latest receipts.');
        return;
      }
      window.location.hash =
        choice.action === 'location'
          ? 'locations'
          : choice.action === 'release'
            ? 'history'
            : 'stored';
      window.location.reload();
    } catch {
      if (owner.isCurrent())
        setError(
          'Check the receipts before trying again. A repeat with the same details is safe.',
        );
    } finally {
      if (owner.isCurrent()) setBusy(false);
    }
  }
  return (
    <form
      onSubmit={save}
      data-form-id="staff.parcel-custody"
      className="w-full min-w-0 space-y-3 rounded-xl bg-[#f6f3ec] p-4"
    >
      <fieldset className="min-w-0 space-y-3" disabled={busy}>
        <legend className="font-bold">
          {choice.action === 'location'
            ? location
              ? 'Edit bin'
              : 'Add a bin'
            : title[choice.action]}
        </legend>
        {choice.action === 'location' ? (
          <>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="min-w-0 font-semibold">
                Site name
                <input
                  name="site"
                  className={input}
                  defaultValue={location?.site}
                  list="known-sites"
                  required
                  maxLength={60}
                />
              </label>
              <datalist id="known-sites">
                {[...new Set(data.bins.map((bin) => bin.site))].map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </datalist>
              <label className="min-w-0 font-semibold">
                Bin name
                <input
                  name="bin"
                  className={input}
                  defaultValue={location?.bin}
                  required
                  maxLength={60}
                />
              </label>
            </div>
            {location ? (
              <label className="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  className="size-5"
                  name="enabled"
                  defaultChecked={location.enabled}
                />
                Open this bin for storage
              </label>
            ) : (
              <input type="hidden" name="enabled" value="open" />
            )}
            <p>
              Use a site and bin you can find in person. You can rename or close
              an empty bin later.
            </p>
          </>
        ) : (
          <>
            {choice.action !== 'release' && (
              <label className="block min-w-0 font-semibold">
                Destination bin
                <select
                  name="placeId"
                  required
                  defaultValue=""
                  className={input}
                >
                  <option disabled value="">
                    Choose a bin
                  </option>
                  {available.map((bin) => (
                    <option key={bin.id} value={bin.id}>
                      {binName(bin)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block font-semibold">
              Paper receipt number
              <input
                name="reference"
                className={input}
                required
                minLength={3}
                maxLength={47}
                autoComplete="off"
              />
            </label>
            <p className="text-sm">
              Use 3–47 letters, numbers, dots, slashes or dashes. Leave out
              names and phone numbers.
            </p>
            <p>
              {choice.action === 'release'
                ? 'This removes only the storage hold. Other holds still apply. Book a pickup separately.'
                : 'Courier pickup waits until Super Admin releases this parcel. Stock and ownership stay the same.'}
            </p>
          </>
        )}
        <label className="flex min-h-11 items-center gap-3 font-semibold">
          <input
            type="checkbox"
            name="confirmed"
            required
            className="size-5 shrink-0"
          />
          {choice.action === 'location'
            ? 'I checked this location.'
            : choice.action === 'release'
              ? 'I checked the parcel out and kept the receipt.'
              : 'I checked the sealed parcel, receipt and bin.'}
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={solid}>
            {busy ? 'Saving…' : title[choice.action]}
          </button>
          <button type="button" className={action} onClick={close}>
            Cancel
          </button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function ParcelStorage({
  actorId,
  data,
}: {
  actorId: string;
  data: CustodyWorkspace;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [query, setQuery] = useState('');
  const [copy, setCopy] = useState<Receipt | null>(null);
  const sites = new Set(data.bins.map((bin) => bin.site));
  const open = data.bins.filter((bin) => bin.enabled);
  const occupied = (id: string) =>
    data.current.filter((row) => row.placeId === id).length;
  const matches = (...values: (string | null)[]) =>
    values.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const current = data.current.filter((row) =>
    matches(
      row.shop,
      row.orderNumber,
      ...data.bins.filter((bin) => bin.id === row.placeId).map(binName),
    ),
  );
  const ready = data.ready.filter((row) => matches(row.shop, row.orderNumber));
  const history = data.history.filter((row) =>
    matches(row.shop, row.orderNumber, row.place, row.from, row.reference),
  );
  const editor = choice ? (
    <StorageEditor
      key={choice.action}
      actorId={actorId}
      choice={choice}
      data={data}
      close={() => setChoice(null)}
    />
  ) : null;
  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <p>
        Keep sealed parcels here before pickup. Only Super Admin can store, move
        or release them.
      </p>
      <nav aria-label="Parcel storage" className="flex flex-wrap gap-2">
        <a href="#stored" className={action}>
          {data.current.length} stored
        </a>
        <a href="#ready" className={action}>
          {data.ready.length} ready to store
        </a>
        <a href="#locations" className={action}>
          {sites.size} {sites.size === 1 ? 'site' : 'sites'} · {open.length}{' '}
          open bins
        </a>
        <a href="#history" className={action}>
          Receipts
        </a>
      </nav>
      {(!data.active || data.unavailable) && (
        <p className="rounded-xl border bg-[#fff5de] p-4">
          New storage and moves are {data.unavailable ? 'unavailable' : 'off'}.
          You can still release parcels and manage locations.{' '}
          <Link
            href="/admin/control-centre"
            className="font-semibold underline"
          >
            Check the Control Centre
          </Link>
        </p>
      )}
      <label className="block font-semibold">
        Find a parcel or receipt
        <input
          className={input}
          type="search"
          value={query}
          onChange={(event) => {
            setChoice(null);
            setQuery(event.target.value);
          }}
          placeholder="Order, shop, bin or receipt number"
        />
      </label>
      <section className={panel} id="stored">
        <h2 className="text-xl font-bold">Stored parcels</h2>
        {!current.length && (
          <p>
            {query ? 'No matching stored parcels.' : 'No parcels in storage.'}
          </p>
        )}
        {current.map((row) => {
          const bin = data.bins.find((entry) => entry.id === row.placeId);
          return (
            <div key={row.receipt} className={rowClass}>
              <div className="min-w-0">
                <h3 className="font-bold">
                  {row.orderNumber} · {row.shop}
                </h3>
                <p>{bin ? binName(bin) : 'Check the storage receipt'}</p>
                <p className="text-sm">
                  Stored {format.format(row.since)} Nepal time
                </p>
                {data.now - row.since >= 86400000 && (
                  <p className="text-sm font-semibold text-[#9f3921]">
                    Stored for a day or more. Check the pickup plan.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {row.revision &&
                  open.some((place) => place.id !== row.placeId) && (
                    <button
                      className={action}
                      type="button"
                      onClick={() => setChoice({ action: 'move', row })}
                    >
                      Move
                    </button>
                  )}
                <button
                  className={solid}
                  type="button"
                  onClick={() => setChoice({ action: 'release', row })}
                >
                  Release
                </button>
              </div>
              {choice?.row === row && editor}
            </div>
          );
        })}
      </section>
      <section className={panel} id="ready">
        <h2 className="text-xl font-bold">Ready to store</h2>
        <p className="text-sm">
          Only fully packed shop parcels with payment checks done and no courier
          or hold can appear here.
        </p>
        {!open.length && (
          <a
            className="inline-flex min-h-11 items-center font-semibold underline"
            href="#locations"
          >
            Add an open bin first
          </a>
        )}
        {!!open.length && !ready.length && (
          <p>No matching parcels ready for storage.</p>
        )}
        {ready.map((row) => (
          <div key={row.jobId} className={rowClass}>
            <div className="min-w-0">
              <h3 className="font-bold">
                {row.orderNumber} · {row.shop}
              </h3>
              <p>
                {row.items} {row.items === 1 ? 'order line' : 'order lines'}
              </p>
            </div>
            {open.length > 0 && (
              <button
                type="button"
                className={solid}
                onClick={() => setChoice({ action: 'receive', row })}
              >
                Check in
              </button>
            )}
            {choice?.row === row && editor}
          </div>
        ))}
      </section>
      <section id="locations" className={panel}>
        <h2 className="text-xl font-bold">Sites and bins</h2>
        <button
          type="button"
          className={action}
          onClick={() => setChoice({ action: 'location' })}
        >
          Add bin
        </button>
        {choice?.action === 'location' && !choice.row && editor}
        {data.bins.map((bin) => (
          <div key={bin.id} className={rowClass}>
            <div className="min-w-0">
              <h3 className="font-semibold">{binName(bin)}</h3>
              <p>
                {bin.enabled ? 'Open' : 'Closed'} · {occupied(bin.id)} stored
              </p>
            </div>
            {occupied(bin.id) ? (
              <p className="text-sm">Empty this bin before editing.</p>
            ) : (
              <button
                type="button"
                className={action}
                onClick={() => setChoice({ action: 'location', row: bin })}
              >
                Edit bin
              </button>
            )}
            {choice?.row === bin && editor}
          </div>
        ))}
      </section>
      <section id="history" className={panel}>
        <h2 className="text-xl font-bold">Recent receipts</h2>
        <p className="text-sm">Latest 80 actions · Nepal time</p>
        {!history.length && <p>No matching receipts.</p>}
        {history.map((row) => (
          <div key={row.id} className={rowClass}>
            <div className="min-w-0">
              <h3 className="font-semibold">
                {past[row.action]} · {row.orderNumber ?? row.place}
              </h3>
              {row.shop && (
                <p>
                  {row.shop} · {row.place}
                </p>
              )}
              <p>
                {row.reference} · {format.format(row.at)} · {row.actor}
              </p>
            </div>
            <button
              type="button"
              className={action}
              onClick={() => setCopy(copy?.id === row.id ? null : row)}
            >
              {copy?.id === row.id ? 'Close receipt' : 'View receipt'}
            </button>
            {copy?.id === row.id && (
              <div className="w-full rounded-xl border p-3">
                <ReceiptCopy row={row} />
                <PrintDocumentButton />
                {createPortal(
                  <div className="hidden" data-storage-print="">
                    <style media="print">
                      {
                        '@page{size:A5 portrait;margin:12mm}body > :not([data-storage-print]){display:none!important}body > [data-storage-print]{display:block!important}'
                      }
                    </style>
                    <ReceiptCopy row={row} />
                  </div>,
                  document.body,
                )}
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
