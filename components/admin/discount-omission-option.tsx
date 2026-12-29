export function openDiscountReview() {
  const panel = document
    .getElementById('original-price-evidence')
    ?.closest('details');
  if (!panel) return;
  panel.open = true;
  panel.querySelector('summary')?.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'start' });
}

export function UnverifiedDiscountNotice({
  count,
  canOmit,
  reviewPath,
}: {
  count: number;
  canOmit: boolean;
  reviewPath?: string;
}) {
  if (!count) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {canOmit
        ? `Approval leaves out ${count} unverified ${count === 1 ? 'discount' : 'discounts'}.`
        : 'Check the old price or ask a Super Admin to approve the selling price alone.'}
      {canOmit &&
        reviewPath === undefined &&
        ' Buyers see only the selling price for those choices. The seller doesn’t need to resubmit.'}
      {reviewPath !== undefined && (
        <>
          {' '}
          <a
            className="inline-block font-semibold underline"
            href={reviewPath + '#original-price-evidence'}
            onClick={(event) => {
              if (
                reviewPath ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                event.shiftKey
              )
                return;
              event.preventDefault();
              openDiscountReview();
            }}
          >
            {count === 1 ? 'Check old price' : 'Check old prices'}
          </a>
        </>
      )}
    </p>
  );
}
