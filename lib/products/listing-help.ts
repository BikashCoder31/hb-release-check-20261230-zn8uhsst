export const listingHelpPaused = 'New requests for listing help are paused. You can still save your draft and send a complete product for review.';

// A category review is part of publishing a product. It isn't permission
// to open a new optional help request after a pause.
export function continuingListingHelp(
  work: { state: string; firstCompleteAt: number | null } | null,
  categoryReviewPending: boolean,
) {
  return Boolean(work && (
    (work.firstCompleteAt === null && work.state === 'waiting_seller') ||
    (!categoryReviewPending && (work.state === 'details_needed' ||
      (work.firstCompleteAt === null && work.state === 'in_review')))
  ));
}
