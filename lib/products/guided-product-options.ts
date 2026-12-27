import type { ProductDetailAnswers } from './category-fields';
import { addOfferAxis, removeOfferAxis } from './guided-offers';
import type { OfferMatrix } from './offer-contracts';
import { exchangeField, exchangeFields, exchangeOfferIssues, exchangeValues, optionKey } from './product-promises';

export const productModes = {
  fixed: 'One fixed product',
  colour: 'Colour only',
  size: 'Size only',
  both: 'Colour and size',
  other: 'Other choices, such as packs or designs',
} as const;
export type ProductMode = keyof typeof productModes;

// The saved offers are the source of truth across all three steps and on reload.
export function productMode(matrix: OfferMatrix): ProductMode {
  if (!matrix.axes.length) return matrix.offers.filter(row => row.included).length > 1 ? 'other' : 'fixed';
  const fields = matrix.axes.map(axis => exchangeField(axis.label));
  if (fields.includes(null) || new Set(fields).size !== fields.length) return 'other';
  if (fields.length === 2) return 'both';
  return fields[0] === 'exchangeColours' ? 'colour' : 'size';
}

// Never merge stock, prices or photos. The seller must choose which rows to keep.
export function changeProductMode(matrix: OfferMatrix, mode: Exclude<ProductMode, 'other'>): OfferMatrix | null {
  if (mode === productMode(matrix)) return matrix;
  const labels = mode === 'fixed' ? [] : mode === 'both' ? ['Colour', 'Size'] : [mode === 'colour' ? 'Colour' : 'Size'];
  const wanted = labels.map(exchangeField);
  let next = matrix;
  for (const axis of matrix.axes) {
    if (wanted.includes(exchangeField(axis.label))) continue;
    const reduced = removeOfferAxis(next, axis.id);
    if (!reduced) return null;
    next = reduced;
  }
  if (mode === 'fixed' && next.offers.filter(row => row.included).length > 1) return null;
  for (const label of labels) {
    if (!next.axes.some(axis => exchangeField(axis.label) === exchangeField(label))) next = addOfferAxis(next, label);
  }
  return productMode(next) === mode ? next : null;
}

export function exchangeOptions(matrix: OfferMatrix) {
  return exchangeFields.filter(field => new Set(exchangeValues(matrix, field).map(optionKey)).size > 1);
}

// Reuse the review check instead of promising a swap between different packs or prices.
export function canOfferExchange(matrix: OfferMatrix) {
  const offers = matrix.offers.filter(row => Number(row.price) > 0 && Number(row.unitsPerOffer) > 0);
  const priced = { ...matrix, offers };
  const fields = exchangeOptions(priced);
  if (!fields.length) return false;
  const terms = { exchangeEligible: 'yes', ...Object.fromEntries(fields.map(field => [field, 'all'])) };
  return exchangeOfferIssues(terms, priced).length === 0;
}

// Update the private draft only on a seller action. Never invent a new exchange promise.
export function syncExchangeChoices(answers: ProductDetailAnswers, matrix: OfferMatrix): ProductDetailAnswers {
  const next = { ...answers };
  const available = exchangeOptions(matrix);
  for (const field of exchangeFields) {
    if (!available.includes(field)) delete next[field];
  }
  if (next.exchangeEligible === 'yes' && !available.some(field => next[field])) next.exchangeEligible = 'no';
  return next;
}

export function setExchangeChoice(answers: ProductDetailAnswers, matrix: OfferMatrix, value: string): ProductDetailAnswers {
  const next = { ...answers, exchangeEligible: value };
  if (value === 'yes') {
    const available = exchangeOptions(matrix);
    if (!available.some(field => next[field])) for (const field of available) next[field] = 'all';
  }
  return syncExchangeChoices(next, matrix);
}
