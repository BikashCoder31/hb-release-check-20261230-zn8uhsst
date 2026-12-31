import { bookingRoleBlock } from '../delivery/booking-choice';
import { returnTimes } from '../returns/windows';
import type { LedgerReadiness } from '../operations/ledger-readiness';
import type { ReviewFundingStatus } from '../incentives/review-reward-funding';
import {
  allowed,
  currentSetting,
  features,
  prerequisites,
  type Feature,
  type Panel,
  type Rule,
} from './features';

// Safe, read-only facts for a Super Admin. Do not send the bindings, order data,
// evidence, account identifiers or inventory commit guards to the browser.
export type OperationsSetup = {
  // A failed read must not look like a confirmed choice to stop counting.
  analytics?: boolean | null;
  giftSeasonRecords?: boolean;
  deliveryFunding?: { orders: number; spentPaisa: number } | null;
  conversions: boolean;
  practiceRegistrations?: boolean;
  registrationUploads?: boolean;
  feeLedger?: boolean;
  feeRecords?: LedgerReadiness;
  pointRecords?: LedgerReadiness;
  receivingAccount?: boolean;
  bankOrders?: boolean;
  proofKeys: boolean;
  packingPhotoRecords?: boolean;
  recovery?: {
    issue: 'media' | 'current' | 'backup' | 'mismatch' | null;
    verified: boolean;
    lastPassedAt: number | null;
  };
  rewardLedger: boolean;
  funding?: ReviewFundingStatus;
  station?: {
    ready: boolean;
    checked: boolean;
    expires: number | null;
    openBins: number;
    weightsReady: boolean;
    stage?: 'none' | 'scanned' | 'handed' | 'tracked' | 'problem';
    verification?: 'none' | 'earlier' | 'operator';
    due?: number | null;
  };
  shipping?: { couriers: number; weights: boolean; returns: boolean };
};

// Combined shipping is a global choice, but both shops must also allow
// custody when the parcels are paired. The server checks each one separately.
export function controlDependencies(key: Feature): Feature[] {
  const parents = prerequisites(key);
  if (key === 'combinedShipping') parents.push('warehouseCustody');
  return parents;
}

export const previewRoles = [
  'Customer',
  'Seller',
  'Staff',
  'Super Admin',
] as const;

// Shared by the feature list, shop check, setup and role preview. A saved
// switch is only one part of availability. This never grants permission.
export function controlStatus(
  settings: Panel['settings'],
  key: Feature,
  at: number,
  setup?: Partial<OperationsSetup>,
  shop?: string,
  role?: (typeof previewRoles)[number],
) {
  const rule = (k: Feature) => currentSetting(settings[k], at).rule;
  const chain = [key, ...controlDependencies(key)];
  const blocked =
    chain.find((k) => ['off', 'paused'].includes(rule(k).mode)) ??
    (shop ? chain.find((k) => !allowed(rule(k), shop)) : undefined);
  if (blocked) {
    const parent = blocked === key ? undefined : blocked;
    const limit =
      parent === 'sellerConversion' && setup?.conversions === false
        ? setupNote(parent, setup)
        : null;
    return {
      status: 'Unavailable',
      parent,
      detail: limit
        ? 'Needs ' + features.sellerConversion.name + ' for this shop. ' + limit
        : parent
          ? 'Also needs ' + features[parent].name + ' for the same people.'
          : features[key].off,
    };
  }
  if (key === 'bulkBooking' && role) {
    const detail = bookingRoleBlock(rule(key), role === 'Super Admin');
    if (detail) return { status: 'Unavailable', detail };
  }
  if (key === 'combinedShipping') {
    const custody = rule('warehouseCustody');
    if (custody.mode === 'selected' && new Set(custody.shops).size < 2)
      return {
        status: 'Unavailable',
        parent: 'warehouseCustody' as const,
        detail:
          'Choose at least two shops with different owners in Parcel storage before sending parcels together.',
      };
  }
  const limited = chain.filter((k) => rule(k).mode === 'selected');
  if (
    !shop &&
    limited.length > 1 &&
    !rule(limited[0]).shops.some((id) =>
      limited.every((k) => allowed(rule(k), id)),
    )
  )
    return {
      status: 'Unavailable',
      parent: limited[1],
      detail: 'No shop is selected for all the settings this needs.',
    };
  for (const k of chain) {
    const detail = setupNote(k, setup, at, rule(k));
    if (detail)
      return {
        status: 'Check setup',
        parent: k === key ? undefined : k,
        detail,
      };
  }
  if (key === 'reviewRewards' && at < (rule(key).reviewStartsAt ?? 0))
    return {
      status: 'Unavailable',
      detail:
        'Review points have not started yet. Check the start time under Manage.',
    };
  if (!shop && limited.length)
    return {
      status: 'Choose a shop',
      parent: limited.find((k) => k !== key),
      detail: features[limited[0]].name + ' is limited to selected shops.',
    };
  const windows = rule(key).returnWindows;
  return { status: 'Allowed', detail: windows ? returnTimes(windows) : features[key].on };
}

// Compare both choices at the same time, including scheduled parent rules.
// A proposed choice replaces this feature's previous plan only.
export function affectedShops(
  panel: Pick<Panel, 'settings' | 'shops'>,
  key: Feature,
  rule: Rule,
  at: number,
  setup?: Partial<OperationsSetup>,
) {
  const settings = panel.settings;
  const proposed = {
    ...settings,
    [key]: { ...settings[key], rule, planned: null },
  };
  const values = (choice: Rule) =>
    JSON.stringify({ ...choice, mode: null, shops: [] });
  const edited =
    values(currentSetting(settings[key], at).rule) !== values(rule);
  let changed = 0;
  let packing = 0;
  for (const shop of panel.shops) {
    const before =
      controlStatus(settings, key, at, setup, shop.id).status === 'Allowed';
    const after =
      controlStatus(proposed, key, at, setup, shop.id).status === 'Allowed';
    if (before !== after || (after && edited)) {
      changed++;
      packing += shop.packing;
    }
  }
  return { changed, packing };
}

export const missingSetup = {
  warehouseCustody:
    'Set up an open site and bin in Parcel storage first. You can add a bin while storage is off.',
  parcelHandover:
    'Ask the service owner to check parcel weight records before sellers record pickup receipts.',
  seasonalGifts:
    'Ask the service owner to check gift season records. You can still edit the list of occasions.',
};

export function usesVisitCounts(key: Feature) {
  return key === 'shopAnalytics' || key === 'discoveryReports';
}

export function setupNote(
  key: Feature,
  setup?: Partial<OperationsSetup>,
  at?: number,
  rule?: Rule,
) {
  if (!setup) return null;
  if (key === 'seasonalGifts' && setup.giftSeasonRecords === false)
    return missingSetup.seasonalGifts;
  if (key === 'warehouseCustody' && setup.station?.openBins === 0)
    return missingSetup.warehouseCustody;
  if (
    key === 'parcelHandover' &&
    (setup.shipping?.weights ?? setup.station?.weightsReady) === false
  )
    return missingSetup.parcelHandover;
  if (usesVisitCounts(key)) {
    if (setup.analytics === null)
      return 'We could not check the visit settings. Reload this page. If the check still fails, ask the service owner for help.';
    if (setup.analytics === false)
      return 'Shop and gift reports are paused because visit counting is off. Check Collection state, how long to keep visits and which ones to skip.';
  }
  if (key === 'ncmWeights' && setup.shipping?.weights === false)
    return 'Ask the service owner to check parcel weight records before using these rates.';
  if (key === 'deliverySubsidy') {
    if (setup.deliveryFunding === null)
      return 'Check the delivery discount records before offering more help.';
    if (
      setup.deliveryFunding &&
      rule &&
      ['on', 'selected'].includes(rule.mode) &&
      (rule.deliveryBudgetRs ?? 0) * 100 <
        setup.deliveryFunding.spentPaisa + (rule.deliveryCapRs ?? 0) * 100
    )
      return 'The budget needs room for one more full discount. Check the amount already used.';
  }
  if (
    (key === 'makerRequests' || key === 'upgradeAssistance') &&
    setup.practiceRegistrations === false
  )
    return key === 'makerRequests'
      ? 'Practice upgrades are unavailable here. In the local preview, open Seller Studio → Documents & agreement. Use sample details only.'
      : 'Practice help is unavailable here. In the local preview, the shop owner can invite staff. Use sample details only. The owner sends the request.';
  if (key === 'sellerConversion') {
    if (setup.conversions === false)
      return setup.practiceRegistrations === false
        ? 'Only the live site can activate a registered shop or collect a fee. Leave activation off here.'
        : 'Practice workspace. A switch here cannot activate a real seller or collect money.';
    if (setup.registrationUploads === false)
      return 'The owner needs a private place to send business papers. Ask the service owner to check private storage before turning this on.';
  }
  if (key === 'conversionPayments') {
    if (setup.conversions === false || setup.feeLedger === false)
      return 'Fee payments need a live workspace and the approved bank receipt update. Leave charges off until both are ready.';
    if (setup.receivingAccount === false)
      return 'Choose a verified company bank account before collecting a fee. Free requests can continue.';
  }
  if (key === 'packingPhotos' && setup.packingPhotoRecords === false)
    return 'Ask the service owner to check the private packing photo records before turning this on.';
  if (key === 'packingPhotos' && setup.proofKeys === false)
    return 'Ask the service owner to check private storage and matching recovery keys before requiring photos.';
  if (key === 'proofMaintenance' && setup.proofKeys === false) {
    const problem = setup.recovery?.issue;
    if (problem === 'mismatch')
      return 'The recovery keys do not match. Ask the service owner to check the backup. You can still check the list.';
    if (problem === 'media')
      return 'Private storage is unavailable. Ask the service owner to connect it before making a copy.';
    return 'Ask the service owner to set up protected storage and the separate recovery keys. You can still check the list.';
  }
  if (key === 'reviewRewards' && setup.rewardLedger === false)
    return 'The review points ledger is missing or incomplete. Awards stay blocked until the database update is checked.';
  if (key === 'reviewRewards' && setup.funding) {
    const f = setup.funding;
    if (
      f.state === 'paused' ||
      f.state === 'unavailable' ||
      f.state === 'ended'
    )
      return 'Open Loyalty programme and check that it is running with funds for reviews.';
    const starts = Math.max(at ?? 0, rule?.reviewStartsAt ?? 0);
    if (
      rule?.reviewEndsAt &&
      (starts >= rule.reviewEndsAt ||
        starts < (f.startsAt ?? 0) ||
        rule.reviewEndsAt > (f.endsAt ?? 0))
    )
      return 'Choose a start and end within the loyalty programme. Allow time to earn points after this change starts.';
    if (
      (rule?.reviewDailyPoints ?? 0) > f.dailyLimit ||
      (rule?.reviewTotalPoints ?? 0) > f.totalLimit
    )
      return (
        'Keep both limits within the loyalty budget. Allow up to ' +
        f.dailyLimit.toLocaleString('en-US') +
        ' points a day and ' +
        f.totalLimit.toLocaleString('en-US') +
        ' in total.'
      );
    const award = rule?.reviewPoints ?? 1;
    if (award > f.availableTotal)
      return 'There are too few points left for one review. Check the total loyalty budget.';
    if (
      rule?.reviewTotalPoints &&
      f.reviewIssued &&
      award > rule.reviewTotalPoints - f.reviewIssued.total
    )
      return 'There are too few points for one more review. Check the total review limit.';
    if (
      rule?.reviewDailyPoints &&
      f.reviewIssued &&
      starts < f.nextDayAt &&
      award > rule.reviewDailyPoints - f.reviewIssued.today
    )
      return 'The daily review limit leaves too few points. Wait until midnight in Nepal or check the limit.';
    if (rule && starts < f.nextDayAt && award > f.availableToday)
      return 'There are too few points left today. Choose a later day or check the loyalty budget.';
  }
  if (
    (key === 'warehouseInventory' || key === 'warehouseBilling') &&
    setup.station
  ) {
    const station = setup.station;
    if (station.stage === 'problem')
      return 'The last equipment or courier check failed. Start a new check in Warehouse stock before taking in more items.';
    if (!station.openBins) return missingSetup.warehouseCustody;
    if (
      !station.ready ||
      !station.expires ||
      (at !== undefined && station.expires <= at)
    )
      return 'Print and scan a sample and confirm the courier in Warehouse stock. The check must still be valid at the start time.';
  }
  if (key === 'combinedShipping' && setup.shipping) {
    if (!setup.shipping.weights || !setup.shipping.returns)
      return 'Ask the service owner to check parcel weights and failed delivery records. Keep new shared pickups off for now.';
    if (!setup.shipping.couriers)
      return 'Set up a manual courier with a tracking link before booking a shared pickup.';
  }
  return null;
}
