'use client';

import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { createPortal } from 'react-dom';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { PrintDocumentButton } from '@/components/commerce/print-document-button';
import {
  WarehouseBills,
  warehouseMoney,
} from '@/components/commerce/warehouse-bills';
import { readParcelPhoto } from '@/components/seller/parcel-camera';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { WarehouseWorkspace } from '@/lib/orders/warehouse-inventory';

type Lot = WarehouseWorkspace['current'][number];
type Action =
  | Exclude<
      WarehouseWorkspace['history'][number]['action'],
      'test' | 'scanPhoto' | 'scanReader'
    >
  | 'scan';
const stationSteps = {
  scan: {
    heading: 'Step 1 of 4 · Print and scan',
    action: 'Save scan',
    help: 'Print the label and stick it on an empty sample. Scan the paper before midnight in Nepal. Use no customer goods or details.',
    confirm: 'I printed this label and scanned the paper.',
  },
  handoff: {
    heading: 'Step 2 of 4 · Hand over the sample',
    action: 'Save handover',
    help: 'Arrange a test with the courier outside this site. Ask them to take the empty sample and give you a test receipt.',
    confirm: 'The courier accepted this sample for a test.',
  },
  track: {
    heading: 'Step 3 of 4 · Check tracking',
    action: 'Save tracking',
    help: 'Look up the sample with the courier. Check the number and wait for a pickup update.',
    confirm: 'I saw the pickup update for this sample.',
  },
  back: {
    heading: 'Step 4 of 4 · Check the return',
    action: 'Confirm return',
    help: 'Match the label on the returned sample to the code above. This finishes the check. It lasts 30 days from the scan.',
    confirm: 'I have the same sample back and checked the return receipt.',
  },
  problem: {
    heading: 'Report a problem',
    action: 'Stop new stock work',
    help: 'This ends the current check for all shops now. You can still return goods and release ready parcels. Fix the problem and repeat all four steps to start again.',
    confirm: 'I found a problem and want to stop new stock work.',
  },
};
type StationStep = keyof typeof stationSteps;
const isStationStep = (action: Action): action is StationStep =>
  action in stationSteps;
const nextStep = {
  none: 'scan',
  problem: 'scan',
  scanned: 'handoff',
  handed: 'track',
  tracked: 'back',
} as const;
const referenceLabel = {
  handoff: 'Courier test receipt',
  track: 'Tracking number',
  back: 'Return receipt',
};
const heading = 'font-heading text-xl font-semibold';
const panel = 'min-w-0 space-y-4 rounded-2xl border bg-white p-4 sm:p-6';
const field =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[#a5a299] bg-white px-3 text-base font-normal';
const button =
  'inline-flex min-h-11 items-center justify-center rounded-lg border bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50';
const primary =
  'min-h-11 rounded-lg bg-[#14213D] px-4 py-2 text-white font-semibold disabled:opacity-50';
const labels = {
  test: 'Earlier check',
  scanPhoto: 'QR photo checked',
  scanReader: 'Scanner checked',
  handoff: 'Sample handed over',
  track: 'Tracking checked',
  back: 'Sample returned',
  problem: 'Problem reported',
  receive: 'Receive stock',
  check: 'Pass inspection',
  stock: 'Put on shelf',
  move: 'Move stock',
  pick: 'Pick for order',
  pack: 'Pack order',
  release: 'Release for pickup',
  return: 'Return to shop',
  loss: 'Report loss',
  fee: 'Record cost',
};
const stages = {
  received: 'Awaiting inspection',
  checked: 'Checked',
  stocked: 'On shelf',
  picked: 'Picked',
  packed: 'Packed',
  lost: 'Missing · pickup on hold',
  returned: 'Returned',
  released: 'Released',
};
const guidance = {
  receive:
    'Count the packs with the shop. This takes them off sale now. Use a separate receipt for each lot that will be picked together.',
  check:
    'Check the item, pack size, count and condition. Return the lot to the shop if any check fails.',
  stock:
    'Confirm the shelf after placing all packs there. The shop still owns them.',
  move: 'Check the new bin after moving every pack together.',
  pick: 'Match the shop, item and full pack count. Pickup will wait for release. Ask the shop to count what is left after dispatch.',
  pack: 'Check the order, wrap the goods and seal the parcel. The shop still needs to finish its packing steps and confirm the weight.',
  release:
    'Hand the sealed goods to the pickup team. This ends the warehouse hold. Use parcel storage if you need to hold the parcel again.',
  return:
    'Hand the whole lot back to the shop. The shop must count it before putting it back on sale. This ends any warehouse hold on the order.',
  loss: 'Log the missing goods and tell the shop. A picked order stays on hold until the shop takes over with a replacement.',
  fee: 'Save the cost and its receipt for review. No money moves.',
};
const when = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kathmandu',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const binName = (bin: WarehouseWorkspace['bins'][number]) =>
  bin.site + ' · ' + bin.bin;
function TestLabel({ sample }: { sample: WarehouseWorkspace['sample'] }) {
  const { qr, barcode, code } = sample;
  return (
    <div className="max-w-sm space-y-2 rounded-lg bg-white p-3 text-center text-black">
      <p className="font-bold">Test only · Return to staff</p>
      <svg
        aria-label="Test QR"
        className="mx-auto h-36 w-36"
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        shapeRendering="crispEdges"
      >
        <rect width="100%" height="100%" fill="white" />
        <path d={qr.path} />
      </svg>
      <svg
        aria-label="Test barcode"
        className="w-full"
        viewBox={`0 0 ${barcode.width} 80`}
        shapeRendering="crispEdges"
      >
        {barcode.bars.map((bar) => (
          <rect key={bar.x} {...bar} height={80} />
        ))}
      </svg>
      <p className="font-mono">{code}</p>
    </div>
  );
}
type Props = { actorId: string; data: WarehouseWorkspace };
function WorkForm({
  data,
  actorId,
  action,
  lot,
  close,
}: { action: Action; lot?: Lot; close: () => void } & Props) {
  const scope = useOwnedFormScope(actorId);
  const station = isStationStep(action) ? stationSteps[action] : null;
  const [reader, setReader] = useState(false);
  const [code, setCode] = useState('');
  const [offerId, setOfferId] = useState(data.offers[0]?.offerId ?? '');
  const offer = data.offers.find((row) => row.offerId === offerId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState<{ params: string; id: string } | null>(
    null,
  );
  const bins = data.bins.filter(
    (b) => b.enabled && (action !== 'move' || b.id !== lot?.placeId),
  );
  const lost = lot?.stage === 'lost';
  const confirm = station
    ? station.confirm
    : action === 'receive'
      ? 'The shop approved this transfer and count.'
      : action === 'return' && lost
        ? 'The shop has the replacement and will fulfil the order.'
        : 'I checked the goods and the receipt.';
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const details = isStationStep(action)
      ? {
          expected:
            action === 'scan'
              ? data.sample.revision
              : (data.progress?.revision ?? data.sample.revision),
          ...(action === 'scan'
            ? { printerCode: code }
            : action === 'problem'
              ? { note: fields.get('note') }
              : {
                  reference: fields.get('reference'),
                  ...(action === 'handoff'
                    ? { courierName: fields.get('courierName') }
                    : {}),
                }),
        }
      : {
          reference: fields.get('reference'),
          note: fields.get('note'),
          ...(action === 'receive'
            ? {
                expected: offer?.expected,
                offerId,
                quantity: Number(fields.get('quantity')),
                placeId: fields.get('placeId'),
              }
            : {
                expected: lot?.revision,
                lotId: lot?.lotId,
                ...(action === 'move' || action === 'stock'
                  ? { placeId: fields.get('placeId') }
                  : action === 'pick'
                    ? { itemId: fields.get('itemId') }
                    : action === 'fee'
                      ? {
                          amountPaisa: Math.round(
                            Number(fields.get('amountPaisa')) * 100,
                          ),
                        }
                      : {}),
              }),
        };
    const body = {
      action:
        action === 'scan' ? (reader ? 'scanReader' : 'scanPhoto') : action,
      ...details,
      confirmed: fields.has('confirmed'),
    };
    const params = JSON.stringify(body),
      requestId = attempt?.params === params ? attempt.id : crypto.randomUUID();
    setAttempt({ params, id: requestId });
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/admin/orders/inventory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ACTOR_INTENT_HEADER]: actorId,
        },
        body: JSON.stringify({ ...body, requestId }),
      });
      const result = (await response.json()) as {
        receipt?: { id: string };
        error?: string;
      };
      if (!scope.isCurrent()) return;
      if (!response.ok || !result.receipt?.id) {
        setError(result.error ?? 'Refresh and check the last receipt.');
        return;
      }
      const anchor = station
        ? 'station'
        : ['release', 'return', 'loss'].includes(action)
          ? 'history'
          : 'stock';
      window.history.replaceState(window.history.state, '', '#' + anchor);
      window.location.reload();
    } catch {
      if (scope.isCurrent())
        setError(
          'Check the receipt list. You can safely try the same details again.',
        );
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  }
  return (
    <form
      data-form-id="staff.warehouse-inventory"
      onSubmit={save}
      className="min-w-0 w-full rounded-xl bg-[#f6f3ec] p-4"
    >
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <legend className="font-bold">
          {isStationStep(action)
            ? stationSteps[action].heading
            : lost && action === 'return'
              ? 'Shop takes over'
              : labels[action]}
        </legend>
        <p>
          {isStationStep(action)
            ? stationSteps[action].help
            : lost && action === 'return'
              ? 'Check the replacement with the shop before ending the hold. Keep the original loss on record.'
              : guidance[action]}
        </p>
        {action === 'scan' && (
          <>
            <TestLabel sample={data.sample} />
            <PrintDocumentButton />
            {typeof document !== 'undefined' &&
              createPortal(
                <div className="hidden" data-stock-print="">
                  <style media="print">
                    {
                      '@page{size:A5 portrait;margin:10mm}body > :not([data-stock-print]){display:none!important}body > [data-stock-print]{display:block!important}'
                    }
                  </style>
                  <TestLabel sample={data.sample} />
                </div>,
                document.body,
              )}
            <fieldset className="min-w-0">
              <legend className="font-semibold">
                How will you scan the label?
              </legend>
              <div className="flex flex-wrap gap-x-4">
                {[false, true].map((useReader) => (
                  <label
                    key={String(useReader)}
                    className="flex items-center gap-2 min-h-11"
                  >
                    <input
                      type="radio"
                      name="action"
                      checked={reader === useReader}
                      onChange={() => {
                        setCode('');
                        setError('');
                        setReader(useReader);
                      }}
                    />
                    {useReader ? 'Scanner' : 'QR photo'}
                  </label>
                ))}
              </div>
            </fieldset>
            {reader ? (
              <>
                <label className="block">
                  Scan into this box
                  <input
                    name="printerCode"
                    className={field}
                    required
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value.trim().toUpperCase());
                      setError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault();
                    }}
                    onPaste={(e) => {
                      e.preventDefault();
                      setCode('');
                      setError('Scan the paper label with your scanner.');
                    }}
                    autoComplete="off"
                    maxLength={48}
                  />
                </label>
                <p className="text-sm">
                  Click in the box and use a scanner that works like a keyboard.
                  Do not type or paste the code.
                </p>
              </>
            ) : (
              <>
                <label className="block">
                  Take a photo of the printed QR code
                  <input
                    className="mt-1 block w-full min-w-0 max-w-full text-sm"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    capture="environment"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setError('');
                      setBusy(true);
                      setCode('');
                      try {
                        const result = await readParcelPhoto(file);
                        if (scope.isCurrent()) {
                          if (result === data.sample.code) setCode(result);
                          else
                            setError(
                              'That photo shows a different code. Scan the current test label.',
                            );
                        }
                      } catch {
                        if (scope.isCurrent())
                          setError(
                            'Try a clear QR photo under 12 MB or use a scanner.',
                          );
                      } finally {
                        if (scope.isCurrent()) setBusy(false);
                      }
                    }}
                  />
                </label>
                <p className="text-sm">The photo stays on this device.</p>
              </>
            )}
            {code && (
              <output className="block">
                {code === data.sample.code
                  ? 'The code matches this sample.'
                  : 'Clear the box and scan the current label.'}
              </output>
            )}
          </>
        )}
        {action === 'handoff' && (
          <>
            <label className="block">
              Courier name
              <input
                name="courierName"
                className={field}
                required
                minLength={2}
                maxLength={70}
              />
            </label>
          </>
        )}
        {action === 'receive' && offer && (
          <>
            <label className="block">
              Shop and item
              <select
                className={field}
                required
                name="offerId"
                value={offerId}
                onChange={(e) => setOfferId(e.target.value)}
              >
                {data.offers.map((item) => (
                  <option value={item.offerId} key={item.offerId}>
                    {item.shop} · {item.name} · {item.sku}
                  </option>
                ))}
              </select>
            </label>
            <p>
              {offer.available} packs for sale · Each pack has {offer.units}{' '}
              {offer.unit} units.
            </p>
            <p>
              {offer.feePaisa
                ? 'The shop owner will see a one-time fee of ' +
                  warehouseMoney(offer.feePaisa) +
                  ' in Earnings. They can accept or decline it.'
                : 'No warehouse fee for this receipt.'}
            </p>
            <label className="block">
              Packs received
              <input
                className={field}
                type="number"
                name="quantity"
                min={1}
                max={offer.available}
                step={1}
                required
              />
            </label>
          </>
        )}
        {['receive', 'stock', 'move'].includes(action) && (
          <label className="block">
            Destination bin
            <select
              className={field}
              required
              name="placeId"
              defaultValue={action === 'stock' ? (lot?.placeId ?? '') : ''}
            >
              <option value="" disabled>
                Choose a bin
              </option>
              {bins.map((b) => (
                <option key={b.id} value={b.id}>
                  {binName(b)}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === 'pick' && (
          <label className="block">
            Matching order
            <select className={field} required name="itemId" defaultValue="">
              <option value="" disabled>
                Choose an order
              </option>
              {lot?.orders.map((item) => (
                <option key={item.itemId} value={item.itemId}>
                  {item.orderNumber} · {item.quantity} packs
                </option>
              ))}
            </select>
          </label>
        )}
        {action === 'fee' && (
          <label className="block">
            Cost in NPR
            <input
              className={field}
              type="number"
              name="amountPaisa"
              min="0.01"
              step="0.01"
              max="10000000"
              required
            />
          </label>
        )}
        {action !== 'scan' && action !== 'problem' && (
          <label className="block">
            {isStationStep(action) ? referenceLabel[action] : 'Receipt number'}
            <input
              className={field}
              name="reference"
              required
              minLength={3}
              maxLength={47}
              autoComplete="off"
            />
          </label>
        )}
        {(!station || action === 'problem') && (
          <label className="block">
            {action === 'problem' ? 'What went wrong?' : 'What did you check?'}
            <textarea
              className={field}
              required
              minLength={4}
              maxLength={240}
              name="note"
              rows={2}
            />
          </label>
        )}
        {action !== 'scan' && (
          <p className="text-sm">
            Leave out personal names, addresses and phone numbers.
          </p>
        )}
        <label className="flex items-start gap-2">
          <input
            className="mt-1 size-5 shrink-0"
            type="checkbox"
            name="confirmed"
            key={action === 'scan' ? String(reader) + code : action}
            required
          />
          {confirm}
        </label>
        {error && (
          <p className="text-red-800" role="alert">
            {error}
          </p>
        )}
        {action === 'scan' && code !== data.sample.code && (
          <p className="text-sm">
            Scan the matching paper label to save this step.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            className={primary}
            type="submit"
            disabled={action === 'scan' && code !== data.sample.code}
          >
            {isStationStep(action)
              ? stationSteps[action].action
              : lost && action === 'return'
                ? 'Hand back to shop'
                : labels[action]}
          </button>
          <button className={button} type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function WarehouseInventory(props: Props) {
  const { data } = props;
  const [choice, setChoice] = useState<{
    action: Action;
    lotId?: string;
  } | null>(data.due ? { action: nextStep[data.stage] } : null);
  const drill = data.progress?.drill;
  const [query, setQuery] = useState('');
  const matches = (...terms: (string | undefined)[]) =>
    terms.join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const show = (lot?: Lot) =>
    choice && choice.lotId === lot?.lotId ? (
      <WorkForm
        key={choice.action}
        {...props}
        action={choice.action}
        lot={lot}
        close={() => setChoice(null)}
      />
    ) : null;
  const enabledBins = data.bins.filter((bin) => bin.enabled);
  const name = (lot: Lot) => {
    const bin = data.bins.find((b) => b.id === lot.placeId);
    return bin ? binName(bin) : 'Check the bin';
  };
  const visible = data.current.filter((lot) =>
    matches(
      lot.receipt,
      lot.name,
      lot.sku,
      lot.shop,
      lot.order?.orderNumber,
      name(lot),
    ),
  );
  const history = data.history.filter((row) =>
    matches(
      row.reference,
      row.lot?.receipt,
      row.lot?.name,
      row.lot?.sku,
      row.lot?.shop,
      row.lot?.order?.orderNumber,
      row.from ?? '',
      row.to ?? '',
    ),
  );
  return (
    <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
      <section id="station" className={panel}>
        <h2 className={heading}>Before taking stock</h2>
        {!data.live && data.stage !== 'problem' && (
          <p className="rounded-lg bg-amber-50 p-3">
            New stock work is off. After the check, turn on parcel storage and
            warehouse stock for the same shops in{' '}
            <Link href="/admin/control-centre?view=setup" className="underline">
              Control Centre
            </Link>
            .
            {data.current.length > 0 &&
              ' You can still return goods or release a ready parcel.'}
          </p>
        )}
        {data.stage === 'problem' ? (
          <output className="block rounded-lg bg-amber-50 p-3">
            Problem reported. New stock work is stopped for all shops. Fix the
            problem and repeat the four steps. You can still return goods or
            release a ready parcel.
          </output>
        ) : data.checked && data.station ? (
          <p>
            {data.verification === 'earlier' ? 'Earlier check' : 'Staff check'}{' '}
            · {data.station.courierName} · Valid until{' '}
            {when.format(data.station.expires)} Nepal time.
            {data.verification === 'earlier' &&
              ' Complete all four steps to renew.'}
          </p>
        ) : (
          (data.station || data.damaged || !data.due) && (
            <p>
              {data.station
                ? 'The last check expired. '
                : data.damaged
                  ? 'We could not match the last check to its receipt. '
                  : ''}
              Finish the four steps before taking stock.
            </p>
          )
        )}
        <p className="text-sm">
          {!data.due &&
            'Super Admin checks the printer, scanner and courier for all shops. The check lasts 30 days from the scan. '}
          This site saves your checks. It does not contact the courier.
        </p>
        {drill &&
          drill.stage !== 'problem' &&
          (data.due ? (
            <div className="space-y-1 border-l-2 border-[#14213D] pl-3 text-sm">
              <p className="font-semibold">
                {drill.method === 'photo' ? 'QR photo' : 'Scanner'} ·{' '}
                {drill.code} · Scan saved
              </p>
              {'courierName' in drill && (
                <p>
                  {drill.courierName} · Receipt {drill.reference}
                </p>
              )}
              {'tracking' in drill && <p>Tracking number {drill.tracking}</p>}
              <p>
                Finish before {when.format(data.due)} Nepal time. You can come
                back here to continue.
                {data.checked &&
                  ' The current end date stays the same until you finish.'}
              </p>
            </div>
          ) : (
            <p>
              Time ran out for the unfinished check. Print a fresh sample to
              start again.
            </p>
          ))}
        {choice && isStationStep(choice.action) ? (
          show()
        ) : (
          <button
            type="button"
            className={primary}
            onClick={() => setChoice({ action: nextStep[data.stage] })}
          >
            {data.due ? 'Continue check' : 'Check printer and courier'}
          </button>
        )}
        {choice?.action !== 'problem' && data.stage !== 'problem' && (
          <div>
            <button
              type="button"
              className={button}
              onClick={() => setChoice({ action: 'problem' })}
            >
              Report a problem
            </button>
          </div>
        )}
      </section>
      <section id="stock" className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={heading}>Stock by bin</h2>
          {data.offers.length > 0 &&
            enabledBins.length > 0 &&
            choice?.action !== 'receive' && (
              <button
                className={primary}
                type="button"
                onClick={() => setChoice({ action: 'receive' })}
              >
                New receipt
              </button>
            )}
        </div>
        <p>
          Each shop owns its goods. Stock here is off sale. Only the shop can
          count goods back into stock for sale.
        </p>
        {data.billingUnavailable && (
          <p className="rounded-lg bg-amber-50 p-3">
            We could not check warehouse fees. Check the Control Centre before
            taking in more goods. You can still return goods or release a ready
            parcel.
          </p>
        )}
        {!data.weightsReady && (
          <p className="rounded-lg bg-amber-50 p-3">
            Ask the site manager to set up parcel weights before you pick, pack
            or release an order. You can still return goods.
          </p>
        )}
        {enabledBins.length === 0 ? (
          <Link href="/admin/orders/custody" className="underline">
            Add an open bin first
          </Link>
        ) : (
          data.checked &&
          data.live &&
          !data.billingUnavailable &&
          !data.offers.length && (
            <p>No eligible shops have packs available to receive.</p>
          )
        )}
        {choice?.action === 'receive' && show()}
        <label className="block">
          Find a shop, bin, item, order or receipt
          <input
            className={field}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {visible.length === 0 && <p>No open lots found.</p>}
        {visible.map((lot) => (
          <article key={lot.lotId} className="min-w-0 space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="font-bold">
                {lot.shop} · {lot.name}
              </h3>
              <span className="rounded-lg bg-[#f6f3ec] px-3 py-1 text-sm">
                {stages[lot.stage]}
              </span>
            </div>
            <p>
              {lot.sku} · {lot.quantity} packs × {lot.units} {lot.unit} ·{' '}
              {name(lot)}
            </p>
            <p className="text-sm">
              Receipt {lot.receipt} · {when.format(lot.since)} Nepal time{' '}
              {lot.order && ' · Order ' + lot.order.orderNumber}
            </p>
            {lot.stage === 'packed' && !lot.actions.includes('release') && (
              <p>
                Wait for the shop to finish packing and confirm weight. Check
                for a booking or an order hold before release.
              </p>
            )}
            {data.weightsReady &&
              lot.actions.includes('pick') &&
              lot.orders.length === 0 && (
                <p>
                  Wait for a released order in packing with the same shop, item
                  and pack count. Orders with a courier booking cannot be
                  picked.
                </p>
              )}
            {!lot.actions.includes('move') && lot.stage !== 'lost' && (
              <p>
                New work is paused for this shop or the printer and courier
                check is due.
              </p>
            )}
            {lot.stage === 'lost' && (
              <p>Keep pickup on hold until the shop confirms a replacement.</p>
            )}
            {choice?.lotId === lot.lotId ? (
              show(lot)
            ) : (
              <div className="flex flex-wrap gap-2">
                {lot.actions.map((step, index) => {
                  const blocked =
                    (step === 'pick' && !lot.orders.length) ||
                    (step === 'move' && enabledBins.length < 2);
                  return (
                    <button
                      type="button"
                      key={step}
                      disabled={blocked}
                      className={index === 0 ? primary : button}
                      onClick={() =>
                        setChoice({ action: step, lotId: lot.lotId })
                      }
                    >
                      {step === 'return' && lot.stage === 'lost'
                        ? 'Shop takes over'
                        : labels[step]}
                    </button>
                  );
                })}
              </div>
            )}
            {lot.actions.includes('move') && enabledBins.length < 2 && (
              <p>Add a second open bin to move stock.</p>
            )}
          </article>
        ))}
      </section>
      <section className={panel} id="report">
        <h2 className={heading}>Stock and fees by shop</h2>
        <p>
          All receipts since the first delivery. Staff costs stay separate from
          shop bills.
        </p>
        {!data.reports.length && <p>No stock received yet.</p>}
        {data.reports.map((row) => (
          <article key={row.sellerId} className="space-y-1 border-t pt-3">
            <h3 className="font-semibold">
              {row.shop} · {row.received} packs received
            </h3>
            <p>
              {row.held} in storage · {row.released} released · {row.returned}{' '}
              returned · {row.lost} missing
            </p>
            <p>
              Staff costs {warehouseMoney(row.costs)} · Bills{' '}
              {warehouseMoney(row.billed)} · Credits{' '}
              {warehouseMoney(row.credits)}
            </p>
            <p>
              Bills after credits{' '}
              <strong>{warehouseMoney(row.billed - row.credits)}</strong>
            </p>
          </article>
        ))}
      </section>
      <WarehouseBills bills={data.bills} staff actorId={props.actorId} />
      <section id="history" className={panel}>
        <h2 className={heading}>Last 100 receipts</h2>
        {history.length === 0 && <p>No matching receipts yet.</p>}
        {history.map((row) => (
          <details key={row.id} className="border-t py-2">
            <summary className="cursor-pointer py-2 font-semibold">
              {labels[row.action]}
              {row.reference && ' · ' + row.reference}{' '}
              {row.amountPaisa !== null &&
                ' · NPR ' + (row.amountPaisa / 100).toFixed(2)}
            </summary>
            <p>
              {when.format(row.at)} Nepal time · {row.actor}
            </p>
            {row.lot && (
              <p>
                {row.lot.shop} · {row.lot.sku} · {row.lot.quantity} packs ×{' '}
                {row.lot.units} {row.lot.unit} · Receipt {row.lot.receipt}{' '}
                {row.lot.order?.orderNumber}
              </p>
            )}
            <p>
              {row.from}
              {row.from && row.to && row.from !== row.to ? ' → ' : ''}
              {row.to !== row.from && row.to}
              {row.station?.courierName}
            </p>
            {row.progress &&
              row.progress.drill.stage !== 'problem' &&
              'courierName' in row.progress.drill && (
                <p>
                  {row.progress.drill.courierName} · {row.progress.drill.code}
                </p>
              )}
            {row.station?.scan && (
              <p>
                Sample {row.station.scan.code} · Handover{' '}
                {row.station.reference} · Tracking {row.station.scan.tracking}
              </p>
            )}
            {row.note && <p>{row.note}</p>}
          </details>
        ))}
      </section>
    </div>
  );
}
