import { phaseOneMarketplacePolicy } from '../marketplace/policy';
import type { ReturnPolicySnapshot } from './validation';

export type ReturnWindows = Pick<
  ReturnPolicySnapshot,
  | 'generalRequestWindowDays'
  | 'sealedGoodsWindowDays'
  | 'deliveryDamageEvidenceWindowHours'
>;

export function returnWindows(policy: ReturnWindows): ReturnWindows {
  const {
    generalRequestWindowDays,
    sealedGoodsWindowDays,
    deliveryDamageEvidenceWindowHours,
  } = policy;
  return {
    generalRequestWindowDays,
    sealedGoodsWindowDays,
    deliveryDamageEvidenceWindowHours,
  };
}

export const standardWindows = returnWindows(
  phaseOneMarketplacePolicy.value.returns,
);
export const windowFields = [
  ['generalRequestWindowDays', 'Days to ask for a return', 90],
  ['sealedGoodsWindowDays', 'Days if the original seal is intact', 90],
  ['deliveryDamageEvidenceWindowHours', 'Hours to report visible damage', 720],
] as const;

export function parseReturnWindows(
  value: ReturnWindows | undefined,
): ReturnWindows {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !Object.hasOwn(standardWindows, key))
  )
    throw new RangeError('Check the three return times.');
  for (const [key, label, max] of windowFields) {
    const min = standardWindows[key];
    if (
      !Number.isSafeInteger(value[key]) ||
      value[key] < min ||
      value[key] > max
    )
      throw new RangeError(
        label + ' must be a whole number from ' + min + ' to ' + max + '.',
      );
  }
  if (value.sealedGoodsWindowDays < value.generalRequestWindowDays)
    throw new RangeError(
      'Give sealed items at least as many days as other items.',
    );
  return returnWindows(value);
}

export function isExtended(windows: ReturnWindows) {
  return windowFields.some(([key]) => windows[key] !== standardWindows[key]);
}

export function returnTimes(windows: ReturnWindows) {
  return `For eligible items, ask within ${windows.generalRequestWindowDays} days of delivery, or ${windows.sealedGoodsWindowDays} days if the original seal is intact. Try to report visible damage within ${windows.deliveryDamageEvidenceWindowHours} hours. We still review later reports.`;
}
