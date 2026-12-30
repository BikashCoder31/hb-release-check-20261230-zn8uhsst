import type { IntakeSnapshot } from './intake-workspace';
import { detailText } from './category-fields';

export type FactCheck = {
  origin: boolean;
  materials: boolean;
  reference: string;
};
export const blankFactCheck: FactCheck = {
  origin: false,
  materials: false,
  reference: '',
};

function meaningful(value: string) {
  return (
    /\p{L}/u.test(value) &&
    !/^(?:unknown|not stated(?: on the source page)?|not provided|requires seller input|n\/?a|none)\.?$/i.test(
      value,
    )
  );
}

export function validMaterial(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 80 &&
    meaningful(value.trim()) &&
    !/[<>\p{Cc},]/u.test(value)
  );
}

export function materialChoices(raw: readonly string[] | undefined) {
  const labels = [...new Set(raw ?? [])];
  if (labels.length > 50 || !labels.every(validMaterial))
    throw new RangeError('Choose up to 50 materials from the list.');
  return labels;
}

// Only actual public values are eligible. A seller's private evidence reference
// never constitutes verification, and the reviewer's reference stays private.
export function checkableFacts(snapshot: IntakeSnapshot) {
  const country = detailText(snapshot.answers, 'countryOfOrigin');
  const origin =
    country.length <= 100 &&
    meaningful(country) &&
    !/[<>\p{Cc}]/u.test(country) &&
    (snapshot.privateReview.originEvidenceReference?.trim().length ?? 0) >= 4
      ? country
      : '';
  const text = detailText(snapshot.answers, 'materials');
  const labels = [...new Set(text.split(',').map((label) => label.trim()))];
  const materials =
    labels.length <= 50 && labels.every(validMaterial) ? labels : [];
  return { origin, materials, text };
}

export function factCheckIssue(value: FactCheck, snapshot: IntakeSnapshot) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !Object.hasOwn(blankFactCheck, key)) ||
    typeof value.origin !== 'boolean' ||
    typeof value.materials !== 'boolean' ||
    !(value.origin || value.materials)
  )
    return 'Choose the product details you checked.';
  const { origin, materials } = checkableFacts(snapshot);
  if (value.origin && !origin)
    return 'Ask the seller to add a country and a proof reference first.';
  if (value.materials && !materials.length)
    return 'Ask the seller to list each material first.';
  if (
    typeof value.reference !== 'string' ||
    value.reference.trim().length < 6 ||
    value.reference.length > 300 ||
    /[\p{Cc}<>]/u.test(value.reference)
  )
    return 'Enter a private proof reference in 6 to 300 characters or clear both checks.';
  return '';
}
