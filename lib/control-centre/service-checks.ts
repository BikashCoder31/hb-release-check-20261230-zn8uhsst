import { staffReadGuard } from '../db/repositories/staff-mutation-guard';
import { localMailCheckStatus } from '../email/local-mail-check';
import { stagingMailOrigin } from '../email/staging-qa-recipients.mjs';
import {
  readEmailDeliveryOverview,
  readEmailHealthRuntimeConfig,
} from '../operations/email-delivery-overview';
import { readPaymentReadiness } from '../payments/local-check';
import { proofRecordSummary } from '../sellers/proof-maintenance';
import type { SellerProofBindings } from '../sellers/proof-storage';
import {
  canPractise,
  type LocalServiceCheckBindings,
} from '../staging/service-checks';
import { operationalSetup } from './operational-setup';

export type ServiceBindings = SellerProofBindings &
  LocalServiceCheckBindings & {
    DB?: D1Database;
    EMAIL_AUTOMATION_EXPECTED_SINCE?: string | number;
  };

export class ServiceAccessError extends Error {}
export async function checkServiceAccess(db: D1Database, actor: string) {
  await staffReadGuard(
    db,
    actor,
    ['business_settings.manage'],
    ServiceAccessError,
    'super_admin',
  );
}

async function senderStatus(
  db: D1Database,
  bindings: ServiceBindings,
  actor: string,
  now: number,
) {
  const { environment, expectedSince } = readEmailHealthRuntimeConfig(
    bindings,
    now,
  );
  if (!environment) return null;
  const health = await readEmailDeliveryOverview(db, {
    environment,
    expectedSince,
    actorId: actor,
    now,
  });
  const sender = health.services.find((s) => s.serviceKey === 'email.sender');
  return sender
    ? { state: sender.state, lastObservedAt: sender.lastObservedAt }
    : null;
}

// Keep saved evidence and local exercises separate. Never return bindings, key
// labels, file references, courier identifiers or email recipients to the page.
export async function serviceOverview(
  db: D1Database,
  bindings: ServiceBindings,
  actor: string,
) {
  await checkServiceAccess(db, actor);
  const now = Date.now();
  const local = canPractise(db, bindings);
  const [setup, documents, payment, sender] = await Promise.all([
    operationalSetup(db, bindings),
    proofRecordSummary(db).catch(() => null),
    local ? readPaymentReadiness(db).catch(() => null) : null,
    senderStatus(db, bindings, actor, now).catch(() => null),
  ]);
  await checkServiceAccess(db, actor);
  return {
    now,
    setup,
    documents,
    payment,
    sender,
    // The staging branch in the order-emails job logs its own runs on the
    // host. It does not publish regular sender observations to this table.
    separateMailLog: bindings.APP_ORIGIN === stagingMailOrigin,
    local,
    mail: local ? localMailCheckStatus(bindings) : null,
  };
}
export type ServiceOverview = Awaited<ReturnType<typeof serviceOverview>>;
