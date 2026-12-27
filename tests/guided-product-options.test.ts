import assert from 'node:assert/strict';
import test from 'node:test';
import { addOfferAxis, newGuidedOffer, setOfferChoice } from '../lib/products/guided-offers';
import { canOfferExchange, changeProductMode, exchangeOptions, productMode, setExchangeChoice, syncExchangeChoices } from '../lib/products/guided-product-options';
import { exchangeOfferIssues, promiseIssues, publicPromises } from '../lib/products/product-promises';
import { offerPhotoIssues, offerPublicationIssues, validateOfferMatrix, type OfferMatrix } from '../lib/products/offer-contracts';
import { stepForProductField } from '../lib/products/guided-product-steps';

const ring = { ...newGuidedOffer(), sku: 'PINK-RING', price: '300', stockIntent: '20', mediaId: 'pink' };
const fixed = { axes: [], offers: [ring] };
const oldTerms = { exchangeEligible: 'yes', exchangeColours: 'all', exchangeSizes: 'all' };

function choices(kind: 'colour' | 'size' | 'both', labels: string[][]): OfferMatrix {
  const base = changeProductMode(fixed, kind)!;
  let next: OfferMatrix = { ...base, offers: labels.map(() => ({ ...newGuidedOffer(), price: '300', stockIntent: '4' })) };
  for (const [i, row] of next.offers.entries()) {
    for (const [j, axis] of next.axes.entries()) next = setOfferChoice(next, row.id, axis.id, labels[i][j]);
  }
  return next;
}

void test('one fixed key ring repairs only the impossible exchange choice when the seller edits it', () => {
  const details = { colour: 'Pink', size: '7 cm', returnEligible: 'no', warrantyOffered: 'no', guaranteeOffered: 'no' };
  const old = { ...details, ...oldTerms };
  const [issue] = exchangeOfferIssues(old, fixed);
  assert.equal(issue.field, 'exchangeEligible');
  assert.match(issue.reason, /One fixed product/);
  assert.equal(productMode(fixed), 'fixed');
  assert.equal(changeProductMode(fixed, 'fixed'), fixed);
  assert.deepEqual(exchangeOptions(fixed), []);
  assert.equal(canOfferExchange(fixed), false);
  const updated = syncExchangeChoices(old, fixed);
  assert.deepEqual(updated, { ...details, exchangeEligible: 'no' });
  assert.deepEqual(promiseIssues(updated), []);
  assert.deepEqual(exchangeOfferIssues(updated, fixed), []);
  assert.equal(old.exchangeEligible, 'yes');
  assert.deepEqual(publicPromises(updated), { exchangeEligible: 'no', warrantyOffered: 'no', guaranteeOffered: 'no' });
  assert.deepEqual(syncExchangeChoices(details, fixed), details);
});

void test('review links identify the exchange setting or the exact row and field without using the wording', () => {
  const sizes = choices('size', [['Small'], ['Medium'], ['Large']]);
  const exchange = exchangeOfferIssues({ exchangeEligible: 'yes', exchangeSizes: ['Small'] }, sizes);
  assert.equal(exchange[0].field, 'exchangeSizes');
  assert.equal(stepForProductField(exchange[0].field), 1);
  const second = sizes.offers[1];
  const wrong = { ...sizes, offers: sizes.offers.map(row => row === second
    ? { ...row, unitsPerOffer:'0', sku:'<>', mediaId:'missing' } : row) };
  const issues = [...offerPublicationIssues(validateOfferMatrix(wrong)), ...offerPhotoIssues(wrong, new Set())];
  assert.deepEqual(issues.map(issue => issue.field), ['sellerSku', 'packQuantity', 'offerPhoto']);
  for (const issue of issues) {
    assert.equal(issue.offerId, second.id);
    assert.equal(stepForProductField(issue.field), 2);
  }
  assert.equal(stepForProductField(offerPhotoIssues(fixed, new Set())[0].field), 3);
  assert.deepEqual(offerPhotoIssues(fixed, new Set(['pink'])), []);
});

void test('each mode sets up only the requested choices, keeps one saved offer and survives a reload', () => {
  let matrix: OfferMatrix = fixed;
  for (const mode of ['colour', 'size', 'both', 'fixed'] as const) {
    matrix = changeProductMode(matrix, mode)!;
    assert.equal(productMode(structuredClone(matrix)), mode);
    assert.deepEqual(matrix.offers, [ring]);
    assert.deepEqual(exchangeOptions(matrix), []);
  }
  assert.equal(productMode(addOfferAxis(fixed, 'Pack size')), 'other');
  assert.equal(productMode(addOfferAxis(fixed, 'Design')), 'other');
});

void test('only actual choices can be exchanged and a seller chooses whether to allow them', () => {
  const colour = choices('colour', [['Pink'], ['Red'], ['Blue']]);
  const size = choices('size', [['Small'], ['Large']]);
  const both = choices('both', [['Pink', 'Small'], ['Red', 'Large']]);
  assert.deepEqual(setExchangeChoice({}, colour, 'yes'), { exchangeEligible: 'yes', exchangeColours: 'all' });
  assert.deepEqual(setExchangeChoice({}, size, 'yes'), { exchangeEligible: 'yes', exchangeSizes: 'all' });
  assert.deepEqual(setExchangeChoice({}, both, 'yes'), oldTerms);
  assert.deepEqual(syncExchangeChoices({}, both), {});
  assert.deepEqual(exchangeOfferIssues(oldTerms, both), []);
  assert.equal(canOfferExchange(both), true);
  assert.deepEqual(exchangeOptions(choices('both', [['Pink', 'Small'], ['Red', 'Small']])), ['exchangeColours']);
  const subset = { exchangeEligible: 'yes', exchangeColours: ['Pink', 'Red'] };
  assert.deepEqual(syncExchangeChoices(subset, colour), subset);
  assert.deepEqual(syncExchangeChoices(subset, size), { exchangeEligible: 'no' });
  assert.deepEqual(syncExchangeChoices(oldTerms, size), { exchangeEligible: 'yes', exchangeSizes: 'all' });
  for (const patch of [{ included: false }, { browseOnly: true }]) {
    const one = { ...size, offers: [size.offers[0], { ...size.offers[1], ...patch }] };
    assert.deepEqual(exchangeOptions(one), []);
    assert.deepEqual(setExchangeChoice({}, one, 'yes'), { exchangeEligible: 'no' });
  }
});

void test('never combine price, stock or photos and keep the server checks for incompatible offers', () => {
  const both = choices('both', [['Pink', 'Small'], ['Pink', 'Large']]);
  const before = structuredClone(both);
  assert.equal(changeProductMode(both, 'fixed'), null);
  assert.equal(changeProductMode(both, 'colour'), null);
  assert.deepEqual(both, before);
  assert.equal(productMode(changeProductMode(both, 'size')!), 'size');
  for (const patch of [{ price: '400' }, { unitsPerOffer: '2' }, { baseUnit: 'gram' as const }]) {
    const incompatible = { ...both, offers: [both.offers[0], { ...both.offers[1], ...patch }] };
    assert.equal(canOfferExchange(incompatible), false);
    assert.ok(exchangeOfferIssues({ exchangeEligible: 'yes', exchangeSizes: 'all' }, incompatible).length);
  }
});
