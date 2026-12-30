import { SIMULATED_RECORD_LABEL } from '../staging/environment';
import type { DeliveryContext, MailDeliveryReceipt, OutgoingMail } from './delivery-attempts';

// Both local destinations use the same handoff and receipt. A failed write
// must never produce a capture receipt.
export async function captureLocalMail(
  message: OutgoingMail,
  context: DeliveryContext | undefined,
  destination: { receipt: string; write: (contents: string) => Promise<void> },
): Promise<MailDeliveryReceipt> {
  await context?.beforeHandoff();
  const record = {
    ...message,
    messageId: context?.messageId,
    deliveryId: context?.deliveryId,
    attemptId: context?.attemptId,
    capturedAt: Date.now(),
    simulationLabel: SIMULATED_RECORD_LABEL,
  };
  await destination.write(JSON.stringify(record, null, 2) + '\n');
  return { outcome: 'captured', transport: 'capture', receipt: context?.attemptId ?? destination.receipt };
}
