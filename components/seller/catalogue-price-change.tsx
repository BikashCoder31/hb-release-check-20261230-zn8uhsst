'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ProductOutcomeCheck } from '@/components/products/product-access-notice';
import { ProductScopeBoundary, useDenyProductScope } from '@/components/products/product-scope-boundary';
import { usePublicationCommand } from '@/components/products/use-publication-command';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { productSavings } from '@/lib/products/discount';
import { draftCustomerPrice } from '@/lib/products/guided-offers';
import { offerMoney, offerPriceErrors } from '@/lib/products/offer-contracts';
import type { PricingMode } from '@/lib/products/price-additions';
import type { getRetainedProductPriceRequests } from '@/lib/products/price-revision';
import { sellerMoney } from '@/lib/seller/presentation';
import type { ProductWorkspace } from './use-product-intake';

type Source = { ownerId: string; productId: string; draftId: string; pricing: PricingMode | null };
type PriceData = {
  workspace: ProductWorkspace;
  retainedPriceRequests: Awaited<ReturnType<typeof getRetainedProductPriceRequests>>;
};
const endpoint = '/api/seller/product-publications';
const button = 'min-h-11 rounded-lg border px-4 py-2 font-semibold disabled:opacity-60';
const field =
  'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-[#CDBFA8] bg-white px-3 py-2 text-base font-normal';
const sent = 'Price sent for review.';

async function loadPrices(ownerId: string, draftId: string, productId: string, signal?: AbortSignal) {
  const response = await fetch(endpoint + '?draftId=' + encodeURIComponent(draftId), {
    cache: 'no-store',
    signal,
    headers: { 'X-Hastabazaar-Actor': ownerId },
  });
  if ([401, 403].includes(response.status)) return null;
  if (!response.ok) throw new Error();
  const result: PriceData = await response.json();
  const work = result.workspace;
  return work.actorId === ownerId && work.id === draftId && work.publication?.productId === productId ? result : null;
}

function priceSource({ workspace: work, retainedPriceRequests }: PriceData) {
  return JSON.stringify([
    work.revision,
    work.publication?.status,
    work.publication?.currentVersionId,
    work.publication?.revision,
    work.publication?.pendingVersionId,
    work.case?.caseId,
    work.case?.versionId,
    work.case?.revision,
    work.case?.state,
    retainedPriceRequests.map((item) => item.requestId),
  ]);
}

export function CataloguePriceChange({ productName, ...source }: Source & { productName: string }) {
  return (
    <Dialog>
      <DialogTrigger
        className="min-h-11 text-[0.8125rem] font-semibold text-[#A8232E] underline underline-offset-4"
        aria-label={'Change price for ' + productName}
      >
        Change price
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] min-w-0 overflow-y-auto bg-[#FFFDFA] text-[#14213D] sm:max-w-lg sm:p-6">
        <DialogHeader className="min-w-0 gap-1 pr-8">
          <DialogTitle className="text-xl">Change price</DialogTitle>
          <DialogDescription className="break-words text-[#46536F]">{productName}</DialogDescription>
        </DialogHeader>
        <ProductScopeBoundary workspace="seller" actorId={source.ownerId}>
          <PublishedPrice {...source} />
        </ProductScopeBoundary>
      </DialogContent>
    </Dialog>
  );
}

function PublishedPrice({ productId, ownerId, draftId, pricing }: Source) {
  const router = useRouter();
  const deny = useDenyProductScope();
  const [data, setData] = useState<PriceData | null>(null);
  const [failed, setFailed] = useState(false);
  const [read, setRead] = useState(0);
  const [recorded, setRecorded] = useState(false);
  const [ownRequest, setOwnRequest] = useState(false);
  const [checking, setChecking] = useState(false);
  const [choice, setChoice] = useState('');
  const [entry, setEntry] = useState<{ price: string; compareAt: string } | null>(null);
  const [note, setNote] = useState('');
  const id = useId();
  const command = usePublicationCommand(
    endpoint,
    'hb:product-owner:' + ownerId + ':' + draftId,
    async (current) => {
      if (current()) {
        setRecorded(true);
        router.refresh();
      }
    },
    { kind: 'publication_owner', sourceId: draftId, actorId: ownerId },
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const result = await loadPrices(ownerId, draftId, productId, signal);
      if (signal.aborted) return;
      if (!result) {
        deny?.();
        return;
      }
      setData(result);
    }
    void load().catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [deny, ownerId, draftId, productId, read]);

  if (failed)
    return (
      <div role="alert">
        We couldn’t load this price.{' '}
        <button
          className={button}
          onClick={() => {
            setFailed(false);
            setRead(read + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!data) return <output>Loading published prices…</output>;
  if (recorded)
    return (
      <div className="space-y-3" aria-live="polite">
        <p className="font-bold">{ownRequest ? sent : 'Your earlier request was recorded.'}</p>
        <p>
          Check Products for the latest review status. Customers see the new price only after Hastabazaar approves and
          publishes it.
        </p>
        <DialogClose className={button}>Done</DialogClose>
      </div>
    );

  const { workspace: work, retainedPriceRequests } = data;
  const publication = work.publication,
    published = publication?.current,
    review = work.case;
  const offer = published?.offers.find((row) => row.id === choice) ?? published?.offers[0];
  const edit = (
    <Link
      className="section-link inline-flex min-h-11 items-center"
      href={'/seller/products/' + encodeURIComponent(productId) + '/edit'}
    >
      Open product
    </Link>
  );
  const retained = retainedPriceRequests.filter(
    (item) =>
      item.input.baseVersionId === publication?.currentVersionId &&
      item.input.expectedCaseId === review?.caseId &&
      item.input.expectedCaseRevision === String(review?.revision) &&
      item.input.expectedDraftRevision === String(work.revision) &&
      item.expectedRevision === String(publication?.revision),
  );
  if (command.pending || (retained.length && review?.state === 'resolved'))
    return (
      <div className="space-y-3">
        <output className="block">
          {command.busy
            ? 'Sending…'
            : command.status || 'A previous price request hasn’t finished. Check it before sending another.'}
        </output>
        <ProductOutcomeCheck command={command} label="Check if it was received" />
        {command.pending?.payload ? (
          <button className={button} disabled={command.busy} onClick={() => void command.retry()}>
            Retry this price request
          </button>
        ) : (
          retained
            .filter((item) => !command.pending || command.pending.requestId === item.requestId)
            .map((item) => (
              <div key={item.requestId} className="space-y-2">
                <p>
                  {published?.offers.find((row) => row.id === item.input.offerId)?.sku} · NPR {item.input.price}
                  {item.input.compareAt !== undefined &&
                    (item.input.compareAt ? ' · Before discount NPR ' + item.input.compareAt : ' · No discount')}
                </p>
                <button
                  className={button}
                  disabled={!command.canRetryRetained(item.requestId)}
                  onClick={() => {
                    setOwnRequest(true);
                    void command.retryRetained(
                      {
                        action: 'price_only',
                        requestId: item.requestId,
                        expectedRevision: item.expectedRevision,
                        ...item.input,
                      },
                      sent,
                    );
                  }}
                >
                  Retry this price request
                </button>
              </div>
            ))
        )}
        {edit}
      </div>
    );
  if (!published || !offer || !publication?.currentVersionId || publication.status !== 'published' || !review)
    return (
      <div>
        Open this product to check its latest details before changing the price.<div>{edit}</div>
      </div>
    );
  if (review.state !== 'resolved' || publication.pendingVersionId)
    return (
      <div aria-live="polite">
        <p className="font-bold">
          {review.state === 'waiting_seller' ? 'Hastabazaar has asked for changes.' : 'A change is already in review.'}
        </p>
        <p className="mt-1">Finish that review before sending another price. The current price stays in place.</p>
        {edit}
      </div>
    );

  if (work.pricePaused)
    return (
      <div className="space-y-2">
        <output className="block">Price-only requests are off for this shop. You can still edit the full product.</output>
        {edit}
      </div>
    );
  const values = entry ?? offer;
  const price = values.price.trim(),
    compareAt = values.compareAt.trim();
  const original = offerMoney(compareAt);
  const changed = offerMoney(price) !== offer.pricePaisa || original !== offer.compareAtPricePaisa;
  const errors = offerPriceErrors({ price, compareAt, included: true });
  const customer =
    pricing === null
      ? null
      : draftCustomerPrice(price, published.details.returnEligible === 'no' ? 'no' : 'yes', pricing);
  if (customer && original && original <= customer)
    errors.compareAt = 'Use a price higher than the customer price or leave this blank.';
  const savings = customer && productSavings(customer, original);
  const disabled = checking || command.blocked || !changed || !!errors.price || !!errors.compareAt;
  const submit = async () => {
    if (disabled) return;
    const current = command.capture();
    setChecking(true);
    try {
      const fresh = await loadPrices(ownerId, draftId, productId);
      if (!current()) return;
      if (!fresh) {
        deny?.();
        return;
      }
      if (fresh.workspace.pricePaused) {
        setData(fresh);
        return;
      }
      if (priceSource(fresh) !== priceSource(data)) {
        command.setStatus(
          'This product changed. Nothing was sent. Close this window and open it again to check the latest price.',
        );
        return;
      }
    } catch {
      if (current()) command.setStatus('We couldn’t check the current price. Nothing was sent. Please try again.');
      return;
    } finally {
      if (current()) setChecking(false);
    }
    setOwnRequest(true);
    void command.run(
      {
        action: 'price_only',
        requestId: crypto.randomUUID(),
        expectedRevision: String(publication.revision),
        draftId,
        baseVersionId: publication.currentVersionId,
        expectedDraftRevision: String(work.revision),
        expectedCaseId: review.caseId,
        expectedCaseRevision: String(review.revision),
        replaceVersionId: review.versionId,
        offerId: offer.id,
        price,
        compareAt,
        note: note.trim(),
      },
      sent,
    );
  };
  return (
    <form
      data-form-id="seller.price-request"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={checking} className="grid min-w-0 gap-3">
        {published.offers.length > 1 && (
          <div>
            <div className="flex min-h-11 items-center justify-between gap-2">
              <label className="font-semibold" htmlFor={id + '-choice'}>
                Product choice
              </label>
              {(entry || note) && (
                <button
                  type="button"
                  className="min-h-11 text-[#A8232E] underline"
                  onClick={() => {
                    setEntry(null);
                    setNote('');
                  }}
                >
                  Reset changes
                </button>
              )}
            </div>
            <select
              id={id + '-choice'}
              className={field}
              disabled={!!entry || !!note || command.busy}
              value={offer.id}
              onChange={(event) => setChoice(event.target.value)}
            >
              {published.offers.map((row, index) => {
                const labels = published.axes
                  .map((axis) => axis.values.find((v) => v.id === row.selection[axis.id])?.label)
                  .filter(Boolean);
                return (
                  <option key={row.id} value={row.id}>
                    {[...labels, row.sku].filter(Boolean).join(' · ') || 'Choice ' + (index + 1)}
                  </option>
                );
              })}
            </select>
          </div>
        )}
        <div>
          <label className="font-semibold">
            Your selling price (NPR)
            <input
              className={field}
              inputMode="decimal"
              required
              aria-invalid={!!errors.price}
              aria-describedby={id + '-price'}
              value={values.price}
              onChange={(event) => setEntry({ price: event.target.value, compareAt: values.compareAt })}
            />
          </label>
          <p className="mt-1 text-[0.8125rem] text-[#46536F]" id={id + '-price'}>
            {errors.price || 'Current selling price · ' + sellerMoney(offer.pricePaisa)}
          </p>
        </div>
        <div>
          <label className="font-semibold">
            Price before discount (NPR, optional)
            <input
              className={field}
              inputMode="decimal"
              aria-invalid={!!errors.compareAt}
              aria-describedby={id + '-original'}
              value={values.compareAt}
              onChange={(event) => setEntry({ price: values.price, compareAt: event.target.value })}
            />
          </label>
          <p className="mt-1 text-[0.8125rem] text-[#46536F]" id={id + '-original'}>
            {errors.compareAt || 'Leave blank for no discount.'}
          </p>
        </div>
        <div aria-live="polite" className="rounded-lg bg-[#F5F1E8] px-4 py-3">
          <p className="text-[0.8125rem] text-[#46536F]">Customer price after approval</p>
          {customer ? (
            <div className="flex flex-wrap items-baseline gap-x-2 font-bold">
              <span className="text-lg">{sellerMoney(customer)}</span>
              {savings && original && (
                <>
                  <del className="font-normal text-[#46536F]">{sellerMoney(original)}</del>
                  <span className="uppercase text-[#236548]">{savings.label}</span>
                </>
              )}
            </div>
          ) : (
            <p>We can’t show the customer price yet.</p>
          )}
          {savings && <p>Customers save {sellerMoney(savings.savedPaisa)}.</p>}
        </div>
        <label className="font-semibold">
          Note for review (optional)
          <textarea
            rows={1}
            className={field}
            maxLength={4000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          {savings && (
            <span className="text-[0.8125rem] font-normal text-[#46536F]">
              Tell us when and where you offered this price. We check it before showing a discount.
            </span>
          )}
        </label>
        <p>
          {!changed && !errors.price && !errors.compareAt ? 'Change either price to send a request. ' : ''}Only prices
          go for review. Other edits stay private. Prices change after approval and publication.
        </p>
        {command.status && <output>{command.status}</output>}
        <button type="submit" disabled={disabled} className={button + ' bg-[#14213D] text-white'}>
          {checking ? 'Checking price…' : 'Send price for review'}
        </button>
      </fieldset>
    </form>
  );
}
