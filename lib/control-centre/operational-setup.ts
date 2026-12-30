import { getEffectiveBusinessSetting } from '../db/repositories/business-settings';
import { hasDiscoveryStorage } from '../catalog/gift-seasons';
import { readDeliveryFunding } from '../checkout/delivery-funding';
import { packingPhotoStorageReady } from '../orders/packing-photos';
import { reviewFundingStatus } from '../incentives/review-reward-funding';
import { proofRecoveryReadiness } from '../sellers/proof-maintenance';
import {
  proofRecoverySetup,
  type SellerProofBindings,
} from '../sellers/proof-storage';
import {
  ledgerReadiness,
  type LedgerReadiness,
} from '../operations/ledger-readiness';
import {
  conversionRuntime,
  upgradeEnvironment,
} from '../managed-commerce/upgrade-environment';
import { conversionStorageReady } from '../managed-commerce/conversion-storage';
import { getVerifiedCompanyReceivingAccount } from '../payments/company-accounts';
import { checkoutBankAccount } from '../checkout/payment-capabilities';
import { warehouseReadiness } from '../orders/warehouse-inventory';
import { locations } from '../orders/parcel-custody';
import { combinedCourierCount } from '../orders/combined-shipping';
import { deliveryFailureSchemaAvailable } from '../shipping/delivery-failure';
import { packedWeightSchemaAvailable } from '../shipping/packed-weight-storage';
import { type OperationsSetup, setupNote } from './operational-status';
import type { Feature } from './features';

function registrationAvailability() {
  try {
    const runtime = upgradeEnvironment();
    return {
      conversions: conversionRuntime(runtime),
      practiceRegistrations: runtime.simulationAllowed,
    };
  } catch {
    // A missing or conflicting runtime enables neither practice nor activation.
    return { conversions: false, practiceRegistrations: false };
  }
}
async function records(
  db: D1Database,
  kind: 'fees' | 'reviews',
): Promise<LedgerReadiness> {
  return ledgerReadiness(db, kind).catch(() => 'unavailable' as const);
}
async function paymentSetup(db: D1Database) {
  const [feeRecords, receivingAccount] = await Promise.all([
    records(db, 'fees'),
    getVerifiedCompanyReceivingAccount(db)
      .then(Boolean)
      .catch(() => false),
  ]);
  return {
    ...registrationAvailability(),
    feeRecords,
    feeLedger: feeRecords === 'ready',
    receivingAccount,
  };
}
async function shippingSetup(db: D1Database) {
  const [couriers, weights, returns] = await Promise.all([
    combinedCourierCount(db).catch(() => 0),
    packedWeightSchemaAvailable(db).catch(() => false),
    deliveryFailureSchemaAvailable(db).catch(() => false),
  ]);
  return { couriers, weights, returns };
}
export async function operationalSetup(
  db: D1Database,
  bindings: SellerProofBindings,
): Promise<OperationsSetup> {
  const [
    fees,
    bankOrders,
    proof,
    station,
    shipping,
    pointRecords,
    funding,
    packingPhotoRecords,
    giftSeasonRecords,
    analytics,
    deliveryFunding,
  ] = await Promise.all([
    paymentSetup(db),
    checkoutBankAccount(db)
      .then(Boolean)
      .catch(() => false),
    proofRecoveryReadiness(db, bindings),
    warehouseReadiness(db).catch(() => null),
    shippingSetup(db),
    records(db, 'reviews'),
    reviewFundingStatus(db),
    packingPhotoStorageReady(db),
    hasDiscoveryStorage(db).catch(() => false),
    getEffectiveBusinessSetting(db, 'first_party_analytics_policy', Date.now())
      .then((p) => p.value.enabled)
      .catch(() => false),
    readDeliveryFunding(db)
      .then(({ orders, spentPaisa }) => ({ orders, spentPaisa }))
      .catch(() => null),
  ]);
  return {
    ...fees,
    analytics,
    giftSeasonRecords,
    deliveryFunding,
    bankOrders,
    registrationUploads: conversionStorageReady(bindings),
    proofKeys: proof.ready,
    packingPhotoRecords,
    recovery: {
      issue: proof.issue,
      lastPassedAt: proof.lastPassedAt,
      verified: proof.verified,
    },
    station: {
      ready: !!station?.ready,
      checked: !!station?.checked,
      expires: station?.expires ?? null,
      // A failed printer check does not prevent storage in a verified bin.
      openBins:
        station?.openBins ??
        (await locations(db).catch(() => null))?.openBins ??
        0,
      weightsReady: shipping.weights,
      stage: station?.stage ?? 'none',
      due: station?.due ?? null,
      verification: station?.verification ?? 'none',
    },
    shipping,
    pointRecords,
    rewardLedger: pointRecords === 'ready',
    funding,
  };
}

// Recheck the relevant live prerequisites on both submission and approval.
// Pausing, declining or withdrawing must remain possible during an outage.
export async function environmentIssue(
  db: D1Database,
  bindings: SellerProofBindings,
  key: Feature,
) {
  if (
    key === 'sellerConversion' ||
    key === 'makerRequests' ||
    key === 'upgradeAssistance'
  )
    return setupNote(key, {
      ...registrationAvailability(),
      registrationUploads: conversionStorageReady(bindings),
    });
  if (key === 'conversionPayments')
    return setupNote(key, await paymentSetup(db));
  if (key === 'packingPhotos')
    return setupNote(key, {
      proofKeys: proofRecoverySetup(bindings).ready,
      packingPhotoRecords: await packingPhotoStorageReady(db),
    });
  if (key === 'proofMaintenance') {
    const config = proofRecoverySetup(bindings);
    return setupNote(key, {
      proofKeys: config.ready,
      recovery: { issue: config.issue, lastPassedAt: null, verified: false },
    });
  }
  if (key === 'combinedShipping' || key === 'ncmWeights')
    return setupNote(key, { shipping: await shippingSetup(db) });
  return null;
}
