// Keep the codes and their meaning stable for previously published reviews.
export const reviewTagPairs = [
  [
    { code: 'as_shown', label: 'Looks like the photos' },
    { code: 'looks_different', label: 'Looks different' },
  ],
  [
    { code: 'well_made', label: 'Well made' },
    { code: 'needs_work', label: 'Needs more care' },
  ],
  [
    { code: 'size_as_shown', label: 'Size as shown' },
    { code: 'size_different', label: 'Size was different' },
  ],
] as const;

export type ReviewTag = (typeof reviewTagPairs)[number][number]['code'];
export const reviewTags = reviewTagPairs.flat();
export const invalidTags = 'Pick one phrase in each row or leave it blank.';
export const tagsPaused = 'Quick review tags are paused. Clear the tags to send your rating.';

// Canonical order makes an exact retry independent of the order of clicks.
export function parseReviewTags(value: unknown): ReviewTag[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > reviewTagPairs.length) return null;
  const result: ReviewTag[] = [];
  for (const pair of reviewTagPairs) {
    const match = pair.find(tag => value.includes(tag.code));
    if (match) result.push(match.code);
  }
  return result.length === value.length ? result : null;
}

export function submittedReviewTags(snapshot: string | null): ReviewTag[] {
  try {
    return parseReviewTags(snapshot ? JSON.parse(snapshot)?.reviewTags : undefined) ?? [];
  } catch {
    return [];
  }
}
