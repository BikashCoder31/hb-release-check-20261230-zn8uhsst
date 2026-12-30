import { usesLocalInvoiceNumbers } from './local-invoice-database';

export type LocalServiceCheckBindings = Readonly<{
  HASTABAZAAR_LOCAL_INVOICE_TEST?: string;
  HASTABAZAAR_RUNTIME_ENV?: string;
  APP_ORIGIN?: string;
  NODE_ENV?: string;
  VITE_USER_NODE_ENV?: string;
  HASTABAZAAR_MAIL_MODE?: string;
  HASTABAZAAR_PAYMENT_MODE?: string;
  HASTABAZAAR_RECIPIENT_DOMAIN?: string;
  HATSKALA_STAGING_NATIVE?: string;
  DEPLOY_TARGET?: string;
  VERCEL?: string;
  VERCEL_ENV?: string;
  CF_PAGES?: string;
  CLOUDFLARE_ENV?: string;
}>;

export function canPractise(
  db: D1Database,
  bindings: LocalServiceCheckBindings,
) {
  return usesLocalInvoiceNumbers(db) && localServiceChecksAllowed(bindings);
}

function conflicts(settings: LocalServiceCheckBindings): boolean {
  return Boolean(
    settings.DEPLOY_TARGET ||
    settings.VERCEL ||
    settings.VERCEL_ENV ||
    settings.CF_PAGES ||
    settings.CLOUDFLARE_ENV ||
    settings.HATSKALA_STAGING_NATIVE === '1' ||
    (settings.NODE_ENV !== undefined && settings.NODE_ENV !== 'development') ||
    (settings.VITE_USER_NODE_ENV !== undefined &&
      settings.VITE_USER_NODE_ENV !== 'development') ||
    (settings.HASTABAZAAR_LOCAL_INVOICE_TEST !== undefined &&
      settings.HASTABAZAAR_LOCAL_INVOICE_TEST !== 'on') ||
    (settings.HASTABAZAAR_RUNTIME_ENV !== undefined &&
      settings.HASTABAZAAR_RUNTIME_ENV !== 'local_staging') ||
    (settings.APP_ORIGIN !== undefined &&
      settings.APP_ORIGIN !== 'http://localhost:3018') ||
    (settings.HASTABAZAAR_MAIL_MODE !== undefined &&
      settings.HASTABAZAAR_MAIL_MODE !== 'capture') ||
    (settings.HASTABAZAAR_PAYMENT_MODE !== undefined &&
      settings.HASTABAZAAR_PAYMENT_MODE !== 'simulated') ||
    (settings.HASTABAZAAR_RECIPIENT_DOMAIN !== undefined &&
      settings.HASTABAZAAR_RECIPIENT_DOMAIN !== 'local.hastabazaar.test'),
  );
}

// localPreviewBindings issues this marker only after checking development,
// capture, simulation and the test domain. The Worker omits those raw values.
// Do not spread or enumerate bindings here. They can include live transports.
export function localServiceChecksAllowed(
  bindings: LocalServiceCheckBindings,
): boolean {
  return (
    bindings.HASTABAZAAR_LOCAL_INVOICE_TEST === 'on' &&
    bindings.HASTABAZAAR_RUNTIME_ENV === 'local_staging' &&
    bindings.APP_ORIGIN === 'http://localhost:3018' &&
    process.env.NODE_ENV !== 'production' &&
    !conflicts(bindings) &&
    !conflicts(process.env)
  );
}
