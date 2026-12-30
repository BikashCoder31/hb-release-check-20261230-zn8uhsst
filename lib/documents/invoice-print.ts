import { readControl } from '../control-centre/access';
import type { LiveManagedInvoiceDocument } from '../db/repositories/live-managed-documents';
import { APPROVED_BILLING_VERSION } from './billing';

// Only use the shop recorded on the authorized invoice. A missing or broken
// optional setting must leave the existing one-copy A4 document available.
export async function invoicePrintOptions(
  db: D1Database,
  document: LiveManagedInvoiceDocument,
  now = Date.now(),
) {
  const shop = document.group.shop;
  if (
    !shop?.id ||
    document.snapshot.billing?.version !== APPROVED_BILLING_VERSION
  )
    return null;
  try {
    const control = await readControl(db, 'invoicePrinting', shop.id, now);
    return control.enabled ? (control.setting.rule.invoicePrint ?? null) : null;
  } catch {
    return null;
  }
}
