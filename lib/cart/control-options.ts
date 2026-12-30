import { MAX_CART_LINES, MAX_ITEM_QUANTITY } from './storage';
import {
  packedWeightMinGrams,
  packedWeightMaxGrams,
} from '../shipping/packed-weight';

export const cartDefaults = {
  cartLimits: { cartLines: MAX_CART_LINES, itemQuantity: MAX_ITEM_QUANTITY },
  ncmWeights: {
    includedGrams: 1000,
    maxGrams: packedWeightMaxGrams,
    extraBpsPerKg: 5000,
  },
  deliverySubsidy: {
    deliveryCapRs: 100,
    deliveryMinimumRs: 1500,
    deliveryBudgetRs: 0,
  },
};
export type CartSettings = Partial<
  typeof cartDefaults.cartLimits &
    typeof cartDefaults.ncmWeights &
    typeof cartDefaults.deliverySubsidy
>;

export function cartField(key: string, field: string) {
  return (
    Object.hasOwn(cartDefaults, key) &&
    Object.hasOwn(cartDefaults[key as keyof typeof cartDefaults], field)
  );
}

export function cartSettings(
  key: string,
  value?: CartSettings & { mode?: string },
): CartSettings {
  if (!Object.hasOwn(cartDefaults, key)) return {};
  const defaults = cartDefaults[key as keyof typeof cartDefaults];
  if (!value) return { ...defaults };
  const active = value.mode === 'on' || value.mode === 'selected';
  if (
    !active &&
    Object.keys(defaults).every((field) => !Object.hasOwn(value, field))
  )
    return { ...defaults };
  function number(
    field: keyof CartSettings,
    label: string,
    min: number,
    max: number,
  ) {
    const n = value?.[field];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max)
      throw new RangeError(
        `For ${label}, enter a whole number from ${min} to ${max}.`,
      );
    return n;
  }
  if (key === 'cartLimits')
    return {
      cartLines: number('cartLines', 'different items', 1, MAX_CART_LINES),
      itemQuantity: number(
        'itemQuantity',
        'quantity per item',
        1,
        MAX_ITEM_QUANTITY,
      ),
    };
  if (key === 'ncmWeights') {
    const includedGrams = number(
      'includedGrams',
      'included weight',
      packedWeightMinGrams,
      packedWeightMaxGrams,
    );
    const maxGrams = number(
      'maxGrams',
      'parcel limit',
      includedGrams,
      packedWeightMaxGrams,
    );
    const extraBpsPerKg = number(
      'extraBpsPerKg',
      'extra price per kg in hundredths of a percent',
      1,
      100000,
    );
    return { includedGrams, maxGrams, extraBpsPerKg };
  }
  const deliveryCapRs = number('deliveryCapRs', 'help per order', 1, 1000000);
  const deliveryMinimumRs = number(
    'deliveryMinimumRs',
    'minimum item total',
    0,
    1000000,
  );
  const deliveryBudgetRs = number(
    'deliveryBudgetRs',
    'total budget',
    0,
    100000000,
  );
  if (active && deliveryBudgetRs < deliveryCapRs)
    throw new RangeError(
      'Set aside enough money for at least one full delivery offer.',
    );
  return { deliveryCapRs, deliveryMinimumRs, deliveryBudgetRs };
}

export function cartLimitIssue(
  items: readonly { quantity: number }[],
  limits = cartDefaults.cartLimits,
) {
  if (items.length > limits.cartLines)
    return `Choose up to ${limits.cartLines} different ${limits.cartLines === 1 ? 'item' : 'items'} for this order. Go back to your cart to change your choice.`;
  if (items.some((item) => item.quantity > limits.itemQuantity))
    return `Choose up to ${limits.itemQuantity} of each item. Lower the quantity in your cart or on the product page.`;
}
