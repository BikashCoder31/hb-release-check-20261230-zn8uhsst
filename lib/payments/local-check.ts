import {
  checkoutBankAccount,
  checkoutCodReady,
} from '../checkout/payment-capabilities';
import { showControl } from '../control-centre/access';
import { usesLocalInvoiceNumbers } from '../staging/local-invoice-database';
import { localServiceChecksAllowed } from '../staging/service-checks';
import { fonepayStorageReady } from './fonepay-checkout-orders';
import {
  FonepayCheckoutError,
  verifyFonepayStatus,
} from './fonepay-checkout-v2';
import { createFonepayRefundSimulator } from './fonepay-refund-simulation';
import { checkoutFonepay, localPaymentClient } from './fonepay-service';
import { REFUND_ROUTE_CAPABILITIES } from './refund-route-capabilities';

export type PaymentReadiness = {
  cod: boolean;
  bank: boolean;
  qr: boolean;
  orders: boolean;
  simulated: boolean;
};
export type PaymentCheck = {
  passed: boolean;
  steps: { name: string; passed: boolean; detail: string }[];
};

function previewTarget(db: D1Database) {
  if (!usesLocalInvoiceNumbers(db) || process.env.NODE_ENV === 'production')
    return null;
  const target = checkoutFonepay(db, 'example-buyer');
  return target?.simulated ? target : null;
}

// Setup only. Do not look up a customer, build a cart or disclose a bank record.
export async function readPaymentReadiness(
  db: D1Database,
): Promise<PaymentReadiness> {
  if (!previewTarget(db))
    return {
      cod: false,
      bank: false,
      qr: false,
      orders: false,
      simulated: false,
    };
  const [cod, bank, qr, orders] = await Promise.all([
    checkoutCodReady(db),
    checkoutBankAccount(db).then(Boolean),
    fonepayStorageReady(db),
    showControl(db, 'orders'),
  ]);
  return { cod, bank, qr, orders, simulated: true };
}

const order = { referenceLabel: 'LOCALCHECK01', amountPaisa: 84025 };

// The local QR client returns a synthetic trace. Exercise the same proof
// checks as a provider reply separately, using only fictional wire values.
function checkAmounts(terminalId: string) {
  const proof = {
    prn: order.referenceLabel,
    merchantCode: terminalId,
    paymentStatus: 'success',
    fonepayTraceId: 12345,
    requestedAmount: '840.25',
    totalTransactionAmount: '840.25',
  };
  if (verifyFonepayStatus(terminalId, order, proof).status !== 'success')
    return false;
  try {
    verifyFonepayStatus(terminalId, order, {
      ...proof,
      totalTransactionAmount: '840.24',
    });
    return false;
  } catch (error) {
    return (
      error instanceof FonepayCheckoutError && error.code === 'invalid_evidence'
    );
  }
}

function checkRefundRetry(transactionId: string) {
  const original = {
    orderId: 'example-order',
    sessionNumber: order.referenceLabel,
    transactionId,
  };
  // Capabilities exist only on this new in-memory fixture, never on the DB or runtime.
  const simulator = createFonepayRefundSimulator(
    {
      [REFUND_ROUTE_CAPABILITIES]: {
        fonepaySimulationAdmission: true,
        fonepaySimulationRetainedRead: true,
      },
    },
    [
      {
        ...original,
        capturedPaisa: order.amountPaisa,
        currency: 'NPR',
        refundEligible: true,
      },
    ],
  );
  const request = {
    original,
    obligationId: 'example-return',
    authorizedPaisa: order.amountPaisa,
    amountPaisa: order.amountPaisa,
    currency: 'NPR',
    idempotencyKey: 'example-request',
  };
  const { providerReference } = simulator.requestRefund(request);
  const proof = {
    original,
    providerReference,
    obligationId: request.obligationId,
    status: 'settled' as const,
    settledPaisa: order.amountPaisa,
    eventReference: 'example-event',
    proofReference: 'example-proof',
  };
  simulator.recordOutcome(proof);
  const retry = simulator.requestRefund(request);
  const replay = simulator.recordOutcome(proof);
  return (
    retry.providerReference === providerReference &&
    retry.status === 'settled' &&
    replay.settledPaisa === order.amountPaisa &&
    replay.remainingPaisa === 0 &&
    !simulator.checkEligibility(request).eligible
  );
}

export async function runPaymentCheck(
  db: D1Database,
  runtime: unknown,
): Promise<PaymentCheck> {
  const steps: PaymentCheck['steps'] = [];
  function stop(name: string, detail: string) {
    steps.push({ name, passed: false, detail });
    return { passed: false, steps };
  }
  if (
    !runtime ||
    typeof runtime !== 'object' ||
    !localServiceChecksAllowed(runtime) ||
    !previewTarget(db)
  )
    return stop(
      'Local preview',
      'Use the checked local preview with test payments turned on.',
    );
  if (!(await fonepayStorageReady(db)))
    return stop(
      'QR records',
      'Ask the service owner to check the local QR payment records.',
    );

  let name = 'Test QR code';
  try {
    const target = previewTarget(db);
    const pending = target && localPaymentClient(db, target);
    const paid = target && localPaymentClient(db, target, true);
    if (!target || !pending || !paid)
      return stop(name, 'Reopen the checked local preview and try again.');
    const qr = await pending.generateQr(order);
    const waiting = await pending.getStatus(order);
    if (
      qr.qrString !== 'local-' + order.referenceLabel ||
      waiting.status !== 'pending'
    )
      return stop(
        name,
        'The sample did not wait for payment. Ask the service owner to check it.',
      );
    steps.push({
      name,
      passed: true,
      detail: 'The sample order waited for payment.',
    });

    name = 'Test payment';
    const result = await paid.getStatus(order);
    const retry = await paid.getStatus(order);
    if (
      result.status !== 'success' ||
      !result.traceId ||
      retry.status !== 'success' ||
      result.traceId !== retry.traceId
    )
      return stop(
        name,
        'The two checks did not confirm the same payment. Ask the service owner for help.',
      );
    steps.push({
      name,
      passed: true,
      detail: 'Both checks found the same test payment.',
    });

    name = 'Amount check';
    if (!checkAmounts(target.terminalId))
      return stop(
        name,
        'Ask the service owner to check how the paid amount is matched.',
      );
    steps.push({
      name,
      passed: true,
      detail: 'NPR 840.25 matched. A payment one paisa short was blocked.',
    });

    name = 'Refund retry';
    if (!checkRefundRetry(result.traceId))
      return stop(
        name,
        'Ask the service owner to check how repeat refunds are handled.',
      );
    steps.push({
      name,
      passed: true,
      detail: 'The same test refund counted once, even after a retry.',
    });
    return { passed: true, steps };
  } catch {
    return stop(
      name,
      'The test stopped. Try again. If it stops here again, tell the service owner.',
    );
  }
}
