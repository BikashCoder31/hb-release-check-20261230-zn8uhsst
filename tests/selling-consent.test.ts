import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  sellingConsent,
  registeredConsent,
} from '../lib/sellers/selling-consent';

void test('seller consent names the company and matches the offer without rounding away partial percentages', () => {
  for (const [held, share] of [
    [0, 100],
    [1175, 88.25],
    [2000, 80],
  ]) {
    const text = sellingConsent('Example Shop', held);
    assert.ok(
      text.includes('Example Shop,') &&
        text.includes('my ' + share + '% share'),
    );
  }
  assert.match(registeredConsent, /commission rate/);
});

void test('seller instructions and errors do not ask people to accept a company identity or label the language of the text', () => {
  const paths = [
    'lib/db/repositories/managed-maker-details.ts',
    'lib/managed-commerce/activation.ts',
    'lib/forms/plain-language.ts',
    'lib/sellers/selling-consent.ts',
    'lib/managed-commerce/accepted-terms.ts',
    'lib/managed-commerce/registered-transition.ts',
    'components/admin/managed-maker-activation-form.tsx',
  ];
  for (const directory of [
    'components/seller',
    'app/sell',
    'app/api/seller',
    'app/api/seller-applications',
  ]) {
    for (const child of readdirSync(directory, {
      recursive: true,
      encoding: 'utf8',
    })) {
      if (/\.tsx?$/.test(child)) paths.push(directory + '/' + child);
    }
  }
  for (const path of paths)
    assert.doesNotMatch(
      readFileSync(path, 'utf8'),
      /\bEnglish\s+(?:(?:Registered|selling|seller)\s+)*(?:terms|agreement)\b|(?:terms|agreement)\s+in English\b|accept[^.\n]{0,90}company identity/i,
      path,
    );
});
