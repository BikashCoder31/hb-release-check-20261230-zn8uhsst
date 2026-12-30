import type {LiveManagedInvoiceDocument} from '@/lib/db/repositories/live-managed-documents';
import {ApprovedBillingDocument} from './approved-billing-document';
import { orderPaymentLabel } from '@/lib/documents/order-payment';
import {InvoicePrintView} from './invoice-print-view';
import type {InvoicePrint} from '@/lib/control-centre/packing';
import {documentMoney,documentDate} from '@/lib/documents/billing';
export function LiveManagedInvoiceDocumentView({document,printing}:{
 document:LiveManagedInvoiceDocument;
 printing?:InvoicePrint|null;
}){
 const contents=(copy=false)=><>
  <ApprovedBillingDocument snapshot={document.snapshot} kind="commercial_invoice" documentNumber={document.invoiceNumber} group={document.group}
    paymentLabel={orderPaymentLabel(document)} notice={`${document.invoiceNumber.startsWith('HB-TEST-')?'LOCAL TEST INVOICE · For testing only. ':''}${document.status!=='issued'?` Document status: ${document.status}.`:''}`}/>
  {document.adjustments.length?<section className="mx-auto mt-6 max-w-4xl bg-white p-6"><h2 className="text-xl font-semibold">Correction documents</h2><p>The original invoice remains unchanged. These records show its linked corrections.</p><ul className="mt-3 space-y-3">{document.adjustments.map(adjustment=><li id={copy?undefined:'adjustment-'+adjustment.id} key={adjustment.id}><strong>{adjustment.adjustmentNumber}</strong> · {adjustment.kind==='credit_note'?'Credit note':'Debit note'} · {documentDate(adjustment.issuedAt)} · NPR {documentMoney(adjustment.amountPaisa)}</li>)}</ul></section>:null}
 </>;
 return <main id="main-content" tabIndex={-1} className="min-h-screen bg-slate-100 px-3 py-7 print:bg-white print:p-0">
  <InvoicePrintView orderNumber={document.snapshot.orderNumber} invoiceId={document.id}
    options={printing} extraCopy={printing && printing.copies>1 ? contents(true) : null}>
    {contents()}
  </InvoicePrintView>
 </main>;
}
