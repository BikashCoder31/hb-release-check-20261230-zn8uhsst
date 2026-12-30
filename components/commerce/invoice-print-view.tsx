'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { InvoicePrint } from '@/lib/control-centre/packing';
import { PrintDocumentButton } from './print-document-button';

// Apply only to a checked print job. The screen, native print shortcut and
// older invoices retain the original one-copy A4 layout.
function printStyle(size: InvoicePrint['size']) {
  if (size === 'A4') return '';
  const thermal = size === 'thermal';
  return `@media print {
    @page {size:${thermal ? '100mm 150mm' : 'A5'}; margin:${thermal ? '4mm' : '7mm'}}
    .shop-bill{min-height:0;display:block;line-height:1.3}
    .shop-bill .invoice-top{gap:6px;break-inside:avoid}
    .shop-bill .invoice-wordmark{font-size:20px}
    .shop-bill .invoice-brand{min-width:0;gap:6px}
    .shop-bill .invoice-brand img{width:36px;height:36px}
    .shop-bill .invoice-parties,.shop-bill .invoice-facts,.shop-bill .bill-addresses{gap:8px}
    .shop-bill .invoice-facts{grid-template-columns:1fr 1fr}
    .shop-bill .invoice-parties>section+section{padding-left:8px}
    .shop-bill .invoice-parties strong,.shop-bill .bill-total{font-size:14px}
    .shop-bill .bill-table td,.shop-bill .bill-table th{padding:4px 2px;font-size:11px}
    .shop-bill .bill-summary{grid-template-columns:1fr 1fr;gap:10px}
    .shop-bill .bill-summary dl div{gap:5px}
    .shop-bill footer{flex-wrap:wrap}
    #main-content section,.invoice-print-copy{overflow-wrap:anywhere}
    ${
      thermal
        ? `
    .shop-bill .bill-summary{grid-template-columns:1fr;break-inside:auto}
    .shop-bill .invoice-summary,.shop-bill .bill-summary dl{break-inside:avoid}
    .shop-bill .bill-table col:nth-child(1){width:7%!important}
    .shop-bill .bill-table col:nth-child(2){width:32%!important}
    .shop-bill .bill-table col:nth-child(3){width:8%!important}
    .shop-bill .bill-table col:nth-child(4){width:11%!important}
    .shop-bill .bill-table col:nth-child(5){width:20%!important}
    .shop-bill .bill-table col:nth-child(6){width:22%!important}
    .shop-bill .bill-table td,.shop-bill .bill-table th{padding:4px 1px;font-size:10px}
    .shop-bill .invoice-terms{gap:8px}
    `
        : ''
    }
  }`;
}

export function InvoicePrintView({
  orderNumber,
  invoiceId,
  options,
  children,
  extraCopy,
}: {
  orderNumber: string;
  invoiceId: string;
  options?: InvoicePrint | null;
  children: ReactNode;
  extraCopy: ReactNode;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(false);
  const order = '/orders/' + encodeURIComponent(orderNumber);
  const invoice = order + '/managed-invoices/' + encodeURIComponent(invoiceId);
  useEffect(() => {
    function reset() {
      setActive(false);
    }
    window.addEventListener('afterprint', reset);
    return () => window.removeEventListener('afterprint', reset);
  }, []);
  async function check() {
    setBusy(true);
    setMessage('');
    setActive(false);
    try {
      const response = await fetch(invoice + '/print-options', {
        cache: 'no-store',
      });
      if (!response.ok) throw new Error();
      const current = (await response.json()) as InvoicePrint | null;
      if (
        !current ||
        !options ||
        current.size !== options.size ||
        current.copies !== options.copies
      ) {
        setMessage(
          'The print settings changed. Open the invoice again to check the paper and copies.',
        );
        return false;
      }
      flushSync(() => setActive(true));
      return true;
    } catch {
      setMessage(
        'We could not check the print settings. Open the invoice again and try once more.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="mx-auto mb-6 flex max-w-4xl flex-wrap items-center gap-4 print:hidden">
        <a className="underline" href={order}>
          Back to order
        </a>
        {options && (
          <span>
            {options.size === 'thermal'
              ? 'Thermal · 100 × 150 mm'
              : options.size}
            {' · '}
            {options.copies === 1 ? '1 copy' : options.copies + ' copies'}
          </span>
        )}
        <PrintDocumentButton
          beforePrint={options ? check : undefined}
          disabled={busy}
        />
        {message && (
          <p role="alert">
            {message}{' '}
            <a className="underline" href={invoice}>
              Reopen invoice
            </a>
          </p>
        )}
      </div>
      {children}
      {active && options && (
        <>
          {Array.from({ length: options.copies - 1 }, (_, i) => (
            <div
              key={i}
              className="invoice-print-copy hidden print:block print:break-before-page"
            >
              {extraCopy}
            </div>
          ))}
          <style>{printStyle(options.size)}</style>
        </>
      )}
    </>
  );
}
