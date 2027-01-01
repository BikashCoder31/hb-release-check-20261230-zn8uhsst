// Keys are stable. Destinations and eligibility stay under server control.
export const sellerMenuChoices = {
  view: 'View or preview the shop',
  edit: 'Edit the shop or finish registration',
  bank: 'Bank details',
  documents: 'Documents & agreement',
  hints: 'Bank reminders and document fixes',
  help: 'Help & support',
  shopping: 'Switch to shopping',
  browse: 'Browse products',
  staff: 'Admin dashboard for authorised staff',
} as const;

export type SellerMenuChoice = keyof typeof sellerMenuChoices;
export const sellerMenuKeys = Object.keys(sellerMenuChoices) as SellerMenuChoice[];

export function parseSellerMenu(value: unknown): SellerMenuChoice[] {
  if (value === undefined) return [...sellerMenuKeys];
  if (!Array.isArray(value) || value.length > sellerMenuKeys.length ||
      value.some(k => typeof k !== 'string' || !Object.hasOwn(sellerMenuChoices, k)) ||
      new Set(value).size !== value.length) {
    throw new RangeError('Choose each Seller Studio shortcut once from the list.');
  }
  return sellerMenuKeys.filter(k => value.includes(k));
}
