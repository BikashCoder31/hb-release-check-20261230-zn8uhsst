'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { OrderOfferDetails } from '@/components/commerce/order-offer-details';
import { PrintDocumentButton } from '@/components/commerce/print-document-button';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { PackingSlip } from '@/lib/orders/packing-slip';
import { sellerAccessDenied } from '@/lib/sellers/client-access';

export function PackingSheet({ slip }: { slip: PackingSlip }) {
  const ne = slip.printing?.language === 'ne';
  const total = slip.lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <article className="space-y-3 bg-white text-sm text-black [overflow-wrap:anywhere]">
      <header className="break-inside-avoid">
        <h3 className="text-lg font-bold">
          {ne ? 'प्याकिङ सूची' : 'Packing slip'}
        </h3>
        <p>Hastabazaar · {slip.orderNumber}</p>
        <p>
          {ne
            ? 'पसलको प्रति · पार्सल बन्द गर्नुअघि सबै सामान जाँच्नुहोस्।'
            : 'Shop copy · Check each item before sealing the parcel.'}
        </p>
      </header>
      {slip.instructions.map((line) => (
        <p
          key={line}
          className="break-inside-avoid border-2 border-black p-2 font-semibold"
        >
          {line}
        </p>
      ))}
      <ol className="divide-y divide-black border-y border-black">
        {slip.lines.map((line, index) => (
          <li key={index} className="flex break-inside-avoid gap-2 py-3">
            <span
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 border border-black"
            />
            <div className="min-w-0 flex-1">
              <strong>{line.name}</strong>
              <p>SKU {line.sku}</p>
              {line.offer ? (
                <OrderOfferDetails offer={line.offer} forDocument />
              ) : (
                <p>
                  {ne
                    ? 'पहिले छानेको सामान जाँच्नुहोस्। विकल्पहरू सुरक्षित छैनन्।'
                    : 'Check the original item. Options were not saved.'}
                </p>
              )}
            </div>
            <strong className="shrink-0">
              {ne ? 'सङ्ख्या' : 'Qty'} {line.quantity}
            </strong>
          </li>
        ))}
      </ol>
      <p className="text-right font-semibold">
        {ne ? 'जम्मा सङ्ख्या' : 'Total quantity'} {total}
      </p>
    </article>
  );
}

type Sheet = 'slip' | 'gift' | 'handover';
function SheetContents({ slip, sheet }: { slip: PackingSlip; sheet: Sheet }) {
  const ne = slip.printing?.language === 'ne';
  if (sheet === 'gift' && slip.printing?.giftCard)
    return (
      <article className="space-y-5 border p-4 text-black">
        <h3 className="text-lg font-semibold">
          {ne ? 'तपाईंका लागि' : 'A gift for you'}
        </h3>
        <p>{ne ? 'प्राप्तकर्ता' : 'To'} __________________</p>
        <p className="h-20 border-b">{ne ? 'सन्देश' : 'Message'}</p>
        <p>{ne ? 'पठाउने' : 'From'} __________________</p>
      </article>
    );
  if (sheet === 'handover' && slip.printing?.handover)
    return (
      <article className="space-y-4 border p-4 text-black">
        <h3 className="text-lg font-semibold">
          {ne ? 'पार्सल बुझाएको विवरण' : 'Pickup record'} · {slip.orderNumber}
        </h3>
        <p>
          {ne
            ? 'पसलको प्रति · कुरियरको रसिद पनि राख्नुहोस्।'
            : 'Shop copy · Keep the courier receipt too.'}
        </p>
        {(ne
          ? [
              'मिति र समय',
              'कुरियर',
              'पार्सलको तौल (ग्राम)',
              'रसिद नम्बर',
              'दस्तखत',
            ]
          : [
              'Date and time',
              'Courier',
              'Packed weight (g)',
              'Receipt number',
              'Signature',
            ]
        ).map((text) => (
          <p key={text} className="border-b pb-4">
            {text}
          </p>
        ))}
      </article>
    );
  return <PackingSheet slip={slip} />;
}

export function SellerPackingSlip({
  actorId,
  orderId,
}: {
  actorId: string;
  orderId: string;
}) {
  const scope = useOwnedFormScope(JSON.stringify([actorId, orderId]));
  const [slip, setSlip] = useState<PackingSlip | null>(null);
  const [size, setSize] = useState('A4');
  const [sheet, setSheet] = useState<Sheet>('slip');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const printRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const clear = () => printRef.current?.removeAttribute('data-checked');
    window.addEventListener('afterprint', clear);
    return () => window.removeEventListener('afterprint', clear);
  }, []);
  async function load() {
    if (busy) return false;
    setBusy(true);
    setMessage('');
    printRef.current?.removeAttribute('data-checked');
    try {
      const result = await fetch(
        '/api/seller/orders/' + encodeURIComponent(orderId) + '/packing-slip',
        {
          cache: 'no-store',
          headers: { [ACTOR_INTENT_HEADER]: actorId },
        },
      );
      const data = (await result.json()) as PackingSlip | { error: string };
      if (!scope.isCurrent()) return false;
      if (result.status === 401 || result.status === 403)
        sellerAccessDenied(actorId);
      if (!result.ok || 'error' in data || !data.lines?.length) {
        setSlip(null);
        setMessage(
          'error' in data ? data.error : 'Refresh this order before printing.',
        );
        return false;
      }
      if (!slip || JSON.stringify(data) !== JSON.stringify(slip)) {
        setSlip(data);
        setSheet('slip');
        setSize(data.printing?.size ?? 'A4');
        if (slip)
          setMessage(
            'The parcel changed. Check this new slip before printing.',
          );
        return false;
      }
      if (!printRef.current) return false;
      printRef.current.setAttribute('data-checked', 'true');
      return true;
    } catch {
      if (scope.isCurrent()) {
        setSlip(null);
        setMessage(
          'We could not check this parcel. Try again before printing.',
        );
      }
      return false;
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  }
  return (
    <div className="min-w-0 space-y-3 text-sm">
      {!slip ? (
        <button
          className="min-h-11 rounded-lg border bg-card px-3 font-semibold"
          type="button"
          disabled={busy}
          onClick={() => void load()}
        >
          View packing slip
        </button>
      ) : (
        <>
          {(slip.printing?.giftCard || slip.printing?.handover) && (
            <label className="block">
              What to print
              <select
                className="mt-1 block min-h-11 w-full rounded-lg border bg-white px-2"
                disabled={busy}
                value={sheet}
                onChange={(e) => setSheet(e.target.value as Sheet)}
              >
                <option value="slip">Packing slip</option>
                {slip.printing.giftCard && (
                  <option value="gift">Blank gift card</option>
                )}
                {slip.printing.handover && (
                  <option value="handover">Pickup record</option>
                )}
              </select>
            </label>
          )}
          <div className="rounded-lg border bg-white p-3">
            <SheetContents slip={slip} sheet={sheet} />
          </div>
          <p>
            {sheet === 'gift'
              ? 'Write your message by hand. Leave private order details off the card.'
              : sheet === 'handover'
                ? 'This is a blank form. Record collection in Seller Studio after pickup.'
                : 'Keep this list in the shop. Use the courier label for delivery.'}{' '}
            Copies · {slip.printing?.copies ?? 1}
          </p>
          <div className="flex flex-wrap items-center gap-3 [&_button]:min-h-11">
            <label className="flex flex-wrap items-center gap-2 font-semibold">
              Paper size
              <select
                className="min-h-11 rounded-lg border bg-white px-3"
                disabled={busy}
                value={size}
                onChange={(event) => setSize(event.target.value)}
              >
                <option value="A4">A4</option>
                <option value="A5">A5</option>
                <option value="thermal">Thermal · 100 × 150 mm</option>
              </select>
            </label>
            <PrintDocumentButton beforePrint={load} disabled={busy} />
            <button
              type="button"
              className="font-semibold underline"
              disabled={busy}
              onClick={() => {
                setSlip(null);
                setMessage('');
              }}
            >
              Close slip
            </button>
          </div>
          {/* Only the minimized sheet reaches paper. The surrounding workspace
          contains money, account notices and sometimes a second order. */}
          {createPortal(
            <div data-slip-print="" className="hidden" ref={printRef}>
              <style media="print">{`
          @page { size: ${size === 'thermal' ? '100mm 150mm' : size + ' portrait'}; margin: ${size === 'thermal' ? '4mm' : size === 'A5' ? '9mm' : '14mm'}; }
          body > :not([data-slip-print]) { display:none !important; }
          body > [data-slip-print] { display:block !important; }
          [data-slip-print]:not([data-checked]) article, [data-slip-print][data-checked] > p { display:none !important; }
          [data-slip-print] article + article { break-before:page; }
          [data-slip-print] article, [data-slip-print] article * { color:black !important; }
        `}</style>
              <p>
                Use the print button in Seller Studio to check this packing
                slip.
              </p>
              {Array.from(
                { length: slip.printing?.copies ?? 1 },
                (_, index) => (
                  <SheetContents key={index} slip={slip} sheet={sheet} />
                ),
              )}
            </div>,
            document.body,
          )}
        </>
      )}
      {busy ? <output>Checking this parcel…</output> : null}
      {message ? <p role="alert">{message}</p> : null}
    </div>
  );
}
