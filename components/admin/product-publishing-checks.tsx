'use client';

import { taskTime } from '@/lib/admin/task-time';
import { evaluateCategoryReadiness } from '@/lib/products/category-fields';
import type { getProductPublicationReview } from '@/lib/products/publication';

type Review = Awaited<ReturnType<typeof getProductPublicationReview>>;

function ShopChecksLink({ view }: { view: Review }) {
  if (view.presentation.firstOpening === 'ask_admin') {
    return <>Ask a Super Admin to finish the shop checks and turn on orders.</>;
  }
  return (
    <a className="font-semibold underline" href={'/admin/sellers/' + encodeURIComponent(view.sellerId) + '#seller-live-trading'}>
      Check what the shop needs to take orders
    </a>
  );
}

export function CurrentOrderStatus({ view, caseId, compact }: { view: Review; caseId: string; compact: boolean }) {
  if (!view.currentVersionId) return null;
  const { listing, orders, firstOpening } = view.presentation;
  const published = view.currentVersionId === view.candidate.versionId;
  if (!view.canManageAvailability) {
    return published && firstOpening === 'ask_admin' ? <p className="text-sm"><ShopChecksLink view={view}/></p> : null;
  }
  const stockHref = (compact ? '/admin/products/publications/' + encodeURIComponent(caseId) : '') + '#current-order-checks';
  const status = !listing || orders === null
    ? 'Order status unavailable'
    : !listing.visible
      ? 'Hidden from shoppers'
      : orders && listing.canOrder
        ? 'Visible to shoppers · Open for orders'
        : 'Visible to shoppers · Orders on hold';
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">{!published && 'Current listing · '}{status}</p>
      {listing && listing.unchecked > 0 && <p>Seller · Check stock for {listing.unchecked} {listing.unchecked === 1 ? 'option' : 'options'}.</p>}
      {firstOpening && published && orders !== true && <p>
        {orders === false && 'The shop is still closed for orders. '}<ShopChecksLink view={view}/>
      </p>}
      {!firstOpening && orders === false && <p>Staff · <a className="underline" href={'/admin/sellers/' + encodeURIComponent(view.sellerId) + '#seller-readiness'}>Check what the shop needs to take orders</a>.</p>}
      {(!listing?.canOrder || orders !== true) && <a className="inline-block py-2 font-semibold underline" href={stockHref}>See stock and order checks</a>}
    </div>
  );
}

export function PublishingChecks({
  view,
  canApproveAndPublish,
  publishOnly = false,
}: {
  view: Review;
  canApproveAndPublish: boolean;
  publishOnly?: boolean;
}) {
  const snapshot = view.candidate.snapshot;
  const { availability, presentation } = view;
  const eligibility = evaluateCategoryReadiness(
    view.category,
    {
      ...snapshot.answers,
      price: snapshot.offers.offers.find((offer) => offer.included)?.price,
      coverImage: snapshot.mediaIds[0],
    },
    view.category.contract?.eligibilityRequirements,
  );
  const sellerUrl =
    '/admin/sellers/' + encodeURIComponent(view.sellerId) + '#seller-readiness';
  const ordering = view.canReview ? eligibility.ordering : [];
  const held =
    availability.staffWithdrawn ||
    availability.ownerWithdrawn ||
    availability.ownerPaused;
  const waiting =
    presentation.variantPricing === null ||
    !presentation.sellerCanPublish ||
    !view.inventoryMapped ||
    view.categoryChanged ||
    presentation.occasionsUnavailable;
  const firstOpening = presentation.orders !== true && presentation.firstOpening;
  const shopChecks = !firstOpening && view.canManageAvailability && !presentation.orders;
  const automatic = firstOpening === 'planned';
  const sellable = automatic && view.canReview
    ? new Set(snapshot.offers.offers.filter(offer => offer.included && !offer.browseOnly).map(offer => offer.id))
    : null;
  const missingStock = sellable && !view.operationalStock.some(stock =>
    sellable.has(stock.offerId) && stock.revision !== null && !stock.needsReconfirmation && !stock.paused && stock.available > 0);
  const readyToCheck = automatic && !missingStock && !held && !waiting && !ordering.length;
  if (
    !firstOpening &&
    !waiting &&
    !held &&
    !shopChecks &&
    !ordering.length &&
    (!view.canReview || canApproveAndPublish)
  )
    return null;
  return (
    <div className={'space-y-1.5 rounded-xl border px-4 py-3 text-sm ' + (readyToCheck
      ? 'border-[#d4dff0] bg-[#eef3fb] text-[#1E3566]' : 'border-[#ebd6a8] bg-[#fff6e3] text-[#704109]')}>
      {firstOpening && (
        firstOpening === 'ask_admin' ? <p><ShopChecksLink view={view}/></p> :
        firstOpening === 'recheck' ? <p>A Super Admin needs to check this shop again. <ShopChecksLink view={view}/></p> : <>
          <p className="font-semibold">{automatic ? 'Automatic shop opening' : 'Manual shop opening'}</p>
          {readyToCheck ? <p>
            Publishing confirms the price. If all checks pass, Hastabazaar applies the company approval and opens the shop automatically.
            {!publishOnly && view.canReview && ' “Approve for later” keeps orders off.'}
          </p> : <p>
            {automatic ? 'The shop cannot open yet. ' : 'Publishing leaves orders off. A Super Admin turns them on after the shop checks. '}
            {missingStock && (sellable.size
              ? 'Ask the seller to confirm stock for at least one available option. '
              : 'Ask the seller to offer at least one option for sale. ')}
            <ShopChecksLink view={view}/>
          </p>}
        </>
      )}
      {view.categoryChanged && (
        <p>
          The category rules changed. Ask the seller to check the new rules and
          send the product again.
        </p>
      )}
      {presentation.occasionsUnavailable && (
        <p>
          A gift occasion is unavailable. Check the selection with the seller
          before approval.
        </p>
      )}
      {presentation.variantPricing === null && (
        <p>
          We could not check buyer prices. Refresh the product before
          publishing.
        </p>
      )}
      {!presentation.sellerCanPublish && (
        <p>
          This shop cannot publish yet. You can approve for later. Check shop
          approval and any restrictions first.
        </p>
      )}
      {!view.inventoryMapped && (
        <p>
          Match existing stock and orders to the new choices before publishing.
          You can approve for later.
        </p>
      )}
      {view.canReview && !canApproveAndPublish && (
        <p>
          Approval saves the review. A staff member with publishing access can
          publish it afterwards.
        </p>
      )}
      {held && (
        <p>
          Publishing will keep the current hold.{' '}
          {availability.staffWithdrawn && 'Staff have withdrawn the listing. '}
          {availability.ownerWithdrawn && 'The seller has withdrawn it. '}
          {availability.ownerPaused && 'The seller has paused orders.'}
        </p>
      )}
      {shopChecks && (
        <p>
          {presentation.orders === false
            ? 'This shop cannot take new orders yet.'
            : 'We could not check whether this shop can take orders.'}{' '}
          <a href={sellerUrl} className="font-semibold underline">
            Check seller requirements
          </a>
        </p>
      )}
      {!!ordering.length && (
        <p>
          Before customers can order, check these details.{' '}
          {ordering.map((item) => item.reason).join(' ')}
        </p>
      )}
    </div>
  );
}

const decisions: Record<string, string> = {
  approve_only: 'Approved for later',
  approve_and_publish: 'Approved and published',
  publish_approved: 'Published',
  request_changes: 'Changes requested',
  reject: 'Rejected',
};
export function PublicationHistory({ view }: { view: Review }) {
  if (!view.canReview) return null;
  return (
    <details className="rounded-xl border bg-white px-4">
      <summary className="cursor-pointer py-3 font-semibold">
        Review history · {view.presentation.history.length}
      </summary>
      <ol className="divide-y text-sm">
        {view.presentation.history.map((event, index) => (
          <li key={index} className="py-3">
            <strong>
              {decisions[event.action] ?? event.action.replaceAll('_', ' ')}
            </strong>
            <p>
              {event.actor} · {taskTime(event.at)}
            </p>
            {Boolean(event.checkedOrigin || event.checkedMaterials) && (
              <p>Verified details · {[event.checkedOrigin ? 'Origin' : '', event.checkedMaterials ? 'Materials' : ''].filter(Boolean).join(' · ')}</p>
            )}
            <p className="whitespace-pre-wrap break-words text-muted-foreground">
              {event.reason}
            </p>
          </li>
        ))}
      </ol>
      {!view.presentation.history.length && (
        <p className="pb-4 text-sm">
          No decision has been recorded for this submission.
        </p>
      )}
    </details>
  );
}
