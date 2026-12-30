'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Camera, Printer, ScanLine, Package } from 'lucide-react';
import { PrintDocumentButton } from '@/components/commerce/print-document-button';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { ParcelPreview, ParcelScan } from '@/lib/orders/parcel-tools';
import { sellerAccessDenied } from '@/lib/sellers/client-access';
import { PackingSheet } from './packing-slip';
import { readParcelPhoto } from './parcel-camera';

type Order = { id: string; orderNumber: string; name: string; count: number };
type Props = {
  actorId: string;
  orders: Order[];
  codes: boolean;
  max: number;
  prepareMax?: number;
};
type Printed = NonNullable<ParcelPreview['rows'][number]>;
const step = {
  confirmed: 'To prepare',
  packing: 'Preparing',
  ready_for_pickup: 'Ready for pickup',
};
const main =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#14213d] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';
const field =
  'block min-h-11 w-full min-w-0 rounded-lg border border-[#9f9a94] bg-white px-3 font-normal';
const panel = 'min-w-0 space-y-4 rounded-2xl border bg-white p-4 sm:p-6';
const grouped = (code: string) => code.match(/.{4}/g)?.join(' ') ?? code;
const orderLink = (id: string) =>
  '/seller/orders?order=' + encodeURIComponent(id);

function Paper({ row }: { row: Printed }) {
  if (!row.label) return <PackingSheet slip={row.slip} />;
  const { code, qr, barcode } = row.label;
  const ne = row.slip.printing?.language === 'ne';
  return (
    <article className="mx-auto max-w-[100mm] break-inside-avoid space-y-2 bg-white p-2 text-center text-black">
      <h3 className="text-base font-bold">
        Hastabazaar · {ne ? 'पसलको लेबल' : 'Shop label'}
      </h3>
      <svg
        aria-hidden="true"
        data-parcel-qr=""
        className="mx-auto w-[37mm] max-w-full"
        shapeRendering="crispEdges"
        viewBox={'0 0 ' + qr.size + ' ' + qr.size}
      >
        <rect width={qr.size} height={qr.size} fill="white" />
        <path d={qr.path} fill="black" />
      </svg>
      <svg
        aria-hidden="true"
        data-parcel-barcode=""
        className="h-[15mm] w-full"
        shapeRendering="crispEdges"
        preserveAspectRatio="none"
        viewBox={'0 0 ' + barcode.width + ' 56'}
      >
        <rect width={barcode.width} height="56" fill="white" />
        {barcode.bars.map((bar) => (
          <rect
            key={bar.x}
            x={bar.x}
            width={bar.width}
            height="56"
            fill="black"
          />
        ))}
      </svg>
      <p
        className="font-mono text-base font-bold tracking-wider"
        data-parcel-code=""
      >
        {grouped(code)}
      </p>
      <p className="text-xs">
        {ne
          ? 'पसलका लागि मात्र। कुरियरको लेबल छुट्टै टाँस्नुहोस्।'
          : 'Shop use only. Attach a separate courier label.'}
      </p>
    </article>
  );
}

export function ParcelTools({
  actorId,
  orders,
  codes,
  max: printMax,
  prepareMax = 0,
}: Props) {
  const scope = useOwnedFormScope(actorId);
  const [mode, setMode] = useState<'label' | 'slip' | 'scan' | 'start'>(
    codes ? 'label' : printMax > 1 ? 'slip' : 'start',
  );
  const preparing = mode === 'start';
  const max = preparing ? prepareMax : printMax;
  const [result, setResult] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [size, setSize] = useState('A4');
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState<ParcelPreview | null>(null);
  const [scan, setScan] = useState<ParcelScan | null>(null);
  const [code, setCode] = useState('');
  const [tracking, setTracking] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const printRef = useRef<HTMLDivElement>(null);
  const scanner = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const selected = preview?.rows.filter((row) => row !== null) ?? [];
  const list = orders.filter((order) =>
    (order.orderNumber + ' ' + order.name)
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  useEffect(() => {
    const clear = () => printRef.current?.removeAttribute('data-checked');
    window.addEventListener('afterprint', clear);
    return () => window.removeEventListener('afterprint', clear);
  }, []);
  function clearReview() {
    printRef.current?.removeAttribute('data-checked');
    setPreview(null);
    setResult('');
    setScan(null);
    setTracking('');
    setError('');
  }
  async function request(body: Record<string, unknown>) {
    if (busy || !scope.isCurrent()) return false;
    setBusy(true);
    setError('');
    printRef.current?.removeAttribute('data-checked');
    try {
      const response = await fetch('/api/seller/orders/parcels', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          [ACTOR_INTENT_HEADER]: actorId,
        },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as
        | ParcelPreview
        | ParcelScan
        | { error: string };
      if (!scope.isCurrent()) return false;
      if (response.status === 401) sellerAccessDenied(actorId);
      if (!response.ok || 'error' in data) {
        if (response.status !== 400) clearReview();
        setError('error' in data ? data.error : 'Check the parcel again.');
        return false;
      }
      if (data.kind === 'scan') {
        setScan(data);
        setCode(grouped(data.code));
        setTracking('');
      } else if (data.started) {
        clearReview();
        setIds([]);
        setResult(
          'Preparation started for ' +
            data.started +
            (data.started === 1 ? ' order.' : ' orders.') +
            ' Open Orders to finish each parcel.',
        );
      } else if (body.action === 'print') {
        if (
          !preview ||
          !printRef.current ||
          JSON.stringify(preview) !== JSON.stringify(data)
        ) {
          setPreview(data);
          setError('The parcel changed. Check the new preview.');
          return false;
        }
        printRef.current.setAttribute('data-checked', 'true');
        return true;
      } else {
        setSize(data.rows.find((row) => row)?.slip.printing?.size ?? 'A4');
        setPreview(data);
      }
    } catch {
      if (scope.isCurrent()) {
        clearReview();
        setError(
          'We could not check the parcel. Try again. A repeat check is safe.',
        );
      }
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
    return false;
  }
  async function photoCode(file: File) {
    if (busy) return;
    clearReview();
    setBusy(true);
    try {
      const raw = (await readParcelPhoto(file)).toUpperCase();
      if (!scope.isCurrent()) return;
      if (!/^[0-9A-HJKMNP-TV-Z]{16}$/.test(raw)) throw new Error('Wrong label');
      setCode(grouped(raw));
      await request({ action: 'scan', code: raw });
    } catch {
      if (scope.isCurrent())
        setError(
          'We could not read this QR photo. Try a clear close-up or type the code.',
        );
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  }
  const tools = [
    ...(codes
      ? ([
          { id: 'label', name: 'Parcel labels', Icon: Printer },
          { id: 'scan', name: 'Check a parcel', Icon: ScanLine },
        ] as const)
      : []),
    ...(prepareMax > 1
      ? ([
          { id: 'start', name: 'Start several orders', Icon: Package },
        ] as const)
      : []),
    ...(printMax > 1
      ? ([{ id: 'slip', name: 'Packing slips', Icon: Printer }] as const)
      : []),
  ];
  return (
    <div className="space-y-5 [overflow-wrap:anywhere]" aria-busy={busy}>
      <div className="flex flex-wrap gap-2">
        {tools.map(({ id, name, Icon }) => (
          <button
            type="button"
            key={id}
            aria-pressed={mode === id}
            disabled={busy}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border bg-white px-4 py-2 text-sm font-semibold aria-pressed:bg-[#14213d] aria-pressed:text-white"
            onClick={() => {
              clearReview();
              setMode(id);
              if ((id === 'start') !== preparing) setIds([]);
              setSize('A4');
              setCode('');
            }}
          >
            <Icon aria-hidden="true" size={17} />
            {name}
          </button>
        ))}
      </div>
      {mode === 'scan' ? (
        <>
          <form
            data-form-id="seller.parcel-scan"
            className={panel}
            onSubmit={(event) => {
              event.preventDefault();
              clearReview();
              void request({ action: 'scan', code });
            }}
          >
            <h2 className="text-lg font-bold">Find a parcel</h2>
            <p className="text-sm">
              Use a barcode reader or type the 16 letters and numbers on the
              shop label.
            </p>
            <label className="block font-semibold">
              Parcel code
              <input
                ref={scanner}
                className={field + ' mt-1 font-mono uppercase'}
                value={code}
                maxLength={24}
                disabled={busy}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                onChange={(event) => {
                  clearReview();
                  setCode(event.target.value);
                }}
              />
            </label>
            <div className="flex flex-wrap gap-3">
              <button type="submit" className={main} disabled={busy}>
                Find parcel
              </button>
              <input
                ref={photo}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void photoCode(file);
                }}
              />
              <button
                type="button"
                className="inline-flex min-h-11 items-center gap-2 font-semibold underline"
                disabled={busy}
                onClick={() => photo.current?.click()}
              >
                <Camera aria-hidden="true" size={18} />
                Use QR photo
              </button>
            </div>
            <p className="text-sm text-muted-foreground">
              Photos stay on this device. You can also{' '}
              <Link className="underline" href="/seller/orders">
                check the order by hand
              </Link>
              .
            </p>
          </form>
          {scan && (
            <section className={panel}>
              <h2 className="text-lg font-bold">
                {step[scan.stage]} · {scan.slip.orderNumber}
              </h2>
              <PackingSheet slip={scan.slip} />
              <Link
                className="inline-flex min-h-11 items-center font-semibold underline"
                href={orderLink(scan.orderId)}
              >
                Open this order
              </Link>
              {scan.checked ? (
                <output className="block rounded-xl bg-[#e8f3ec] p-3 font-semibold text-[#19523a]">
                  Parcel checked at this step.
                </output>
              ) : (
                <>
                  <p>
                    Match each item and instruction to this label. Saving a
                    check leaves the order and pickup status as they are.
                  </p>
                  <form
                    data-form-id="seller.parcel-evidence"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void request({
                        action: 'check',
                        confirmed: true,
                        code: scan.code,
                        revision: scan.revision,
                      });
                    }}
                  >
                    <button type="submit" disabled={busy} className={main}>
                      I checked this parcel
                    </button>
                  </form>
                </>
              )}
              {scan.checked &&
                scan.handover &&
                (scan.handover.recorded ? (
                  <output className="block font-semibold">
                    Pickup receipt saved. Courier tracking is separate.
                  </output>
                ) : (
                  <form
                    data-form-id="seller.parcel-evidence"
                    className="space-y-3 border-t pt-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void request({
                        action: 'handover',
                        confirmed: true,
                        code: scan.code,
                        revision: scan.revision,
                        tracking,
                      });
                    }}
                  >
                    <h3 className="font-bold">
                      Record pickup · {scan.handover.grams} g
                    </h3>
                    <p>
                      Do this only after the courier takes the parcel. This
                      saves your receipt check. The courier updates tracking
                      separately.
                    </p>
                    <label className="block font-semibold">
                      Tracking number on the pickup receipt
                      <input
                        className={field + ' mt-1'}
                        required
                        maxLength={191}
                        disabled={busy}
                        autoComplete="off"
                        value={tracking}
                        onChange={(event) => setTracking(event.target.value)}
                      />
                    </label>
                    <button className={main} type="submit" disabled={busy}>
                      I handed this parcel to the courier
                    </button>
                  </form>
                ))}
              <button
                type="button"
                disabled={busy}
                className="block min-h-11 font-semibold underline"
                onClick={() => {
                  clearReview();
                  setCode('');
                  scanner.current?.focus();
                }}
              >
                Check another parcel
              </button>
            </section>
          )}
        </>
      ) : (
        <>
          <section className={panel}>
            <h2 className="text-lg font-bold">
              Choose {max === 1 ? 'a parcel' : 'parcels'}
            </h2>
            <p className="text-sm">
              {preparing
                ? 'Choose only orders you are starting now. Check the list before you start.'
                : mode === 'label'
                  ? 'Print a shop code for each parcel. Use a separate courier label for delivery.'
                  : 'Print the items and confirmed instructions for each parcel.'}
            </p>
            {orders.length ? (
              <>
                <label className="block text-sm font-semibold">
                  Find an order
                  <input
                    type="search"
                    value={filter}
                    className={field + ' mt-1'}
                    disabled={busy}
                    onChange={(event) => setFilter(event.target.value)}
                  />
                </label>
                <p className="text-sm font-semibold">
                  {ids.length} of {max} selected
                </p>
                <div className="max-h-72 divide-y overflow-y-auto rounded-lg border px-3">
                  {list.map((order) => (
                    <label
                      key={order.id}
                      className="flex min-h-12 cursor-pointer items-center gap-3 py-2"
                    >
                      <input
                        type="checkbox"
                        className="size-5 shrink-0 accent-[#14213D]"
                        checked={ids.includes(order.id)}
                        disabled={
                          busy || (ids.length >= max && !ids.includes(order.id))
                        }
                        onChange={(event) => {
                          clearReview();
                          setIds(
                            event.target.checked
                              ? [...ids, order.id]
                              : ids.filter((id) => id !== order.id),
                          );
                        }}
                      />
                      <span className="min-w-0 text-sm">
                        <strong className="block">{order.orderNumber}</strong>
                        {order.name}
                        {order.count > 1
                          ? ' + ' + (order.count - 1) + ' more'
                          : ''}
                      </span>
                    </label>
                  ))}
                  {!list.length && (
                    <p className="py-3">No match. Try another order number.</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    className={main}
                    disabled={busy || !ids.length}
                    onClick={() =>
                      void request({
                        action: 'preview',
                        paper: mode,
                        orderIds: ids,
                      })
                    }
                  >
                    Preview{' '}
                    {preparing
                      ? 'orders'
                      : mode === 'slip'
                        ? 'slips'
                        : 'labels'}
                  </button>
                  {ids.length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      className="min-h-11 font-semibold underline"
                      onClick={() => {
                        clearReview();
                        setIds([]);
                        setFilter('');
                      }}
                    >
                      Clear selection
                    </button>
                  )}
                </div>
                {!ids.length && (
                  <p className="text-sm">
                    {preparing
                      ? 'Choose orders to check first.'
                      : 'Select an order to see what can be printed.'}
                  </p>
                )}
              </>
            ) : (
              <p>No parcels to prepare in recent orders.</p>
            )}
          </section>
          {preview && (
            <section className={panel}>
              <h2 className="text-lg font-bold">
                {preparing ? 'Check orders' : 'Print preview'}
              </h2>
              <output className="block font-semibold">
                {selected.length}{' '}
                {preparing ? 'ready to start' : 'ready to print'} ·{' '}
                {ids.length - selected.length} blocked
              </output>
              {preview.rows.map((row, index) => (
                <div key={ids[index]} className="rounded-xl border p-3">
                  {row ? (
                    <>
                      <p className="mb-3 text-sm font-semibold">
                        {row.slip.orderNumber} · {step[row.stage]}
                      </p>
                      <Paper row={row} />
                    </>
                  ) : (
                    <p>
                      <strong>
                        {
                          orders.find((order) => order.id === ids[index])
                            ?.orderNumber
                        }
                      </strong>{' '}
                      is blocked. Check payment, packing requests or pickup in{' '}
                      <Link
                        href={orderLink(ids[index])}
                        className="font-semibold underline"
                      >
                        Orders
                      </Link>
                      .
                    </p>
                  )}
                </div>
              ))}
              {selected.length > 0 && preparing && (
                <>
                  <p>
                    Start all items in the orders marked ready. Blocked orders
                    stay as they are. We will check them again before saving.
                    Pickup stays separate.
                  </p>
                  <button
                    type="button"
                    className={main}
                    disabled={busy}
                    onClick={() =>
                      void request({
                        action: 'prepare',
                        paper: 'start',
                        orderIds: ids,
                        revision: preview.revision,
                      })
                    }
                  >
                    Start preparation for {selected.length}{' '}
                    {selected.length === 1 ? 'order' : 'orders'}
                  </button>
                </>
              )}
              {selected.length > 0 && !preparing && (
                <>
                  <p className="text-sm">
                    Only parcels marked ready will print. We check each one
                    again first.
                  </p>
                  <div className="flex flex-wrap items-center gap-3 [&_button]:min-h-11">
                    <label className="flex min-h-11 flex-wrap items-center gap-2 font-semibold">
                      Paper size
                      <select
                        className="min-h-11 rounded-lg border bg-white px-2"
                        value={size}
                        disabled={busy}
                        onChange={(event) => setSize(event.target.value)}
                      >
                        <option>A4</option>
                        <option>A5</option>
                        <option value="thermal">Thermal · 100 × 150 mm</option>
                      </select>
                    </label>
                    <PrintDocumentButton
                      disabled={busy}
                      beforePrint={() =>
                        request({
                          action: 'print',
                          paper: mode,
                          orderIds: ids,
                          revision: preview.revision,
                        })
                      }
                    />
                  </div>
                  {createPortal(
                    <div data-parcel-print="" className="hidden" ref={printRef}>
                      <style media="print">
                        {'@page{size:' +
                          (size === 'thermal'
                            ? '100mm 150mm'
                            : size + ' portrait') +
                          ';margin:' +
                          (size === 'thermal' ? '4mm' : '10mm') +
                          '}' +
                          'body > :not([data-parcel-print]){display:none!important}body > [data-parcel-print]{display:block!important}' +
                          '[data-parcel-print]:not([data-checked]) article,[data-parcel-print][data-checked]>p{display:none!important}' +
                          '[data-parcel-print] article+article{break-before:page}[data-parcel-print] article *{color:black!important}'}
                      </style>
                      <p>
                        Open Seller Studio and use the print button to check
                        these parcels.
                      </p>
                      {selected.flatMap((row) =>
                        Array.from(
                          { length: row.slip.printing?.copies ?? 1 },
                          (_, index) => (
                            <Paper key={row.orderId + '-' + index} row={row} />
                          ),
                        ),
                      )}
                    </div>,
                    document.body,
                  )}
                </>
              )}
            </section>
          )}
        </>
      )}
      {result && <output className="block font-semibold">{result}</output>}
      {busy && <output className="block">Checking the parcel…</output>}
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[#dfbfb2] bg-[#fff6f0] p-3"
        >
          {error}
        </p>
      )}
    </div>
  );
}
