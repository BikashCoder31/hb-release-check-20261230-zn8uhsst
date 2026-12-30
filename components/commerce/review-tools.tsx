'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Star, ThumbsUp } from 'lucide-react';
import { CustomerYourTurnCard } from '@/components/storefront/customer-your-turn-card';
import { defaultSnoozeDays, reviewPrompts, type Translation } from '@/lib/reviews/options';
import type { HelpfulState, MyReview, Quality, ReviewEdit } from '@/lib/reviews/tools';

const submit = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#14213d] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60';
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[#b8ab98] bg-white p-2 text-base text-[#14213d]';
const summary = 'min-h-11 cursor-pointer py-3 text-sm font-semibold text-[#942633] underline underline-offset-4';

function useReviewAction(id: string, actorId: string, staff = false) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const attempt = useRef<{body: string; requestId: string} | null>(null);
  async function send(payload: object) {
    if (busy) return;
    const body = JSON.stringify(payload);
    if (attempt.current?.body !== body) attempt.current = {body, requestId: crypto.randomUUID()};
    setBusy(true);
    setMessage('');
    try {
      const path = staff ? '/api/admin/reviews/' + encodeURIComponent(id) + '/edit' : '/api/reviews/' + encodeURIComponent(id) + '/actions';
      const response = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Hastabazaar-Actor': actorId},
        body: JSON.stringify({...payload, requestId: attempt.current.requestId})});
      const result = await response.json() as {error?: string; state?: HelpfulState; saved?: boolean};
      if (!response.ok || (!result.saved && !result.state)) {
        setMessage(result.error || 'Please check your choices and try again.');
        return;
      }
      attempt.current = null;
      return result;
    } catch {
      setMessage('We could not confirm this change. Try again with the same choices.');
    } finally { setBusy(false); }
  }
  return {send, busy, notice: message && <p role="alert" className="mt-2 text-sm text-[#942633]">{message}</p>};
}

export function ReviewReminder({orderId, orderNumber, actorId, previous, days = defaultSnoozeDays, heading = reviewPrompts.heading}: {
  days?: number; heading?: Translation;
  orderId: string; orderNumber: string; actorId: string; previous: string | null;
}) {
  const {send, busy, notice} = useReviewAction(orderId, actorId);
  const [confirmation, setConfirmation] = useState('');
  if (confirmation) return <output className="block rounded-lg border p-3 text-sm">{confirmation} You can still rate items from your order.</output>;
  return <CustomerYourTurnCard icon={<Star className="size-5" />} title={<>{heading.en}<span className="block" lang="ne">{heading.ne}</span></>}
    description={orderNumber + ' · Share a review with other shoppers and the makers.'}
    action={<div className="space-y-1">
      <Link href={'/account/reviews/' + encodeURIComponent(orderNumber)} className={submit}>Rate items</Link>
      <form method="post" data-form-id="account.review-reminder" className="flex flex-wrap items-center gap-x-4 text-sm" onSubmit={async event => {
        event.preventDefault();
        const button = (event.nativeEvent as SubmitEvent).submitter;
        if (!(button instanceof HTMLButtonElement)) return;
        const choice = button.value;
        const result = await send({kind: 'reminder', choice, previous, ...(choice === 'later' ? {days} : {})});
        if (result?.saved) setConfirmation(choice === 'later' ? (days === 7 ? 'Reminder paused for seven days.' : 'Reminder paused for ' + days + (days === 1 ? ' day.' : ' days.')) : 'Reminder hidden for this order.');
      }}>
        <button disabled={busy} value="later" className="min-h-11 underline">Remind me in {days} {days === 1 ? 'day' : 'days'}</button>
        <button disabled={busy} value="dismiss" className="min-h-11 underline">Hide for this order</button>
      </form>
      {notice}
    </div>}/>;
}

export function HelpfulVote({id, actorId, initial, enabled}: {id: string; actorId?: string; initial: HelpfulState; enabled: boolean}) {
  const [state, setState] = useState(initial);
  const {send, busy, notice} = useReviewAction(id, actorId ?? '');
  const {count, previous, selected, version} = state;
  const interactive = actorId && state.allowed && (enabled || selected);
  if (!interactive && !count) return null;
  return <div className="mt-3 text-sm">
    <div className="flex flex-wrap items-center gap-3">
      {interactive && <form method="post" data-form-id="account.review-helpful" onSubmit={async event => {
          event.preventDefault();
          const result = await send({kind: 'helpful', previous, version, selected: !selected});
          if (result?.state) setState(result.state);
        }}>
        <button disabled={busy} aria-pressed={selected}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 font-semibold aria-pressed:bg-[#14213d] aria-pressed:text-white">
        <ThumbsUp aria-hidden className="size-4" />{selected ? 'Undo helpful vote' : 'Helpful'}
        </button>
      </form>}
      <output>{count === 1 ? '1 person found this helpful' : count + ' people found this helpful'}</output>
    </div>
    {notice}
  </div>;
}

export function BuyerReviewEdit({review, actorId, enabled}: {review: MyReview; actorId: string; enabled: boolean}) {
  const [sent, setSent] = useState(review.action === 'review.edit_sent');
  const {send, busy, notice} = useReviewAction(review.id, actorId);
  return <div className="mt-3 min-w-0 space-y-2 text-sm">
    <p className="font-semibold">Your published review · {review.rating} out of 5</p>
    {review.title && <p className="wrap-anywhere font-medium">{review.title}</p>}
    {review.body && <p className="whitespace-pre-wrap wrap-anywhere">{review.body}</p>}
    {sent ? <output className="block">Staff are checking your changes. Your current review stays visible.</output> : <>
      {review.action === 'review.edit_declined' && <p>Staff kept your earlier review. You can ask for help below.</p>}
      {review.action === 'review.edit_accepted' && <p>Staff approved your changes.</p>}
      {enabled ? <details>
        <summary className={summary}>Edit review wording or stars</summary>
        <form method="post" data-form-id="account.review-edit" className="space-y-3" onSubmit={async event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const result = await send({kind: 'edit', previous: review.previous, version: review.version,
            title: data.get('title'), body: data.get('body'), ...(data.get('newRating') ? {newRating: Number(data.get('newRating'))} : {})});
          if (result?.saved) setSent(true);
        }}>
          <p>Staff will check your changes first. Your tags and photos stay the same. Leave out names, addresses and order details.</p>
          <label className="block">Change stars (optional)
            <select className={field} name="newRating" defaultValue="">
              <option value="">Keep {review.rating} out of 5</option>
              {[1, 2, 3, 4, 5].filter(stars => stars !== review.rating).map(stars =>
                <option value={stars} key={stars}>{stars} out of 5</option>)}
            </select>
          </label>
          <label className="block">Title (optional)<input className={field} name="title" defaultValue={review.title} maxLength={120}/></label>
          <label className="block">Review (optional)<textarea className={field} name="body" rows={4} defaultValue={review.body} maxLength={2000}/></label>
          <button className={submit} disabled={busy}>Send changes for review</button>
          {notice}
        </form>
      </details> : <p>Review changes are paused. Your review stays saved.</p>}
    </>}
  </div>;
}

export function PrivateScores({itemId, actorId, saved}: {itemId: string; actorId: string; saved: Quality | null}) {
  const [scores, setScores] = useState(saved);
  const {send, busy, notice} = useReviewAction(itemId, actorId);
  const labels = {service: 'Shop service', delivery: 'Delivery'};
  const names = ['service', 'delivery'] as const;
  if (scores) return <output className="mt-3 block text-sm">Private feedback saved. {names.map(name =>
    scores[name] && <span key={name}>{labels[name]} {scores[name]} out of 5. </span>)}</output>;
  return <details className="mt-3 border-t text-sm">
    <summary className={summary}>Rate service and delivery privately</summary>
    <form method="post" data-form-id="account.review-quality" className="space-y-3" onSubmit={async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const values: Quality = {};
      for (const name of names) if (fields.get(name)) values[name] = Number(fields.get(name));
      const result = await send({kind: 'quality', ...values});
      if (result?.saved) setScores(values);
    }}>
      <p>Your scores go to staff and do not change the product stars. Choose one or both. You can send this once.</p>
      {names.map(name => <label key={name} className="block">{labels[name]}
        <select name={name} className={field} defaultValue="">
          <option value="">Skip this question</option>
          {['Very poor', 'Poor', 'Fair', 'Good', 'Excellent'].map((word, index) =>
            <option key={word} value={index + 1}>{index + 1} · {word}</option>)}
        </select>
      </label>)}
      <button className={submit} disabled={busy}>Send private scores</button>
      {notice}
    </form>
  </details>;
}

export function ModerateEdit({id, actorId, draft}: {id: string; actorId: string; draft: ReviewEdit & {proposal: string}}) {
  const [decision, setDecision] = useState('');
  const {send, busy, notice} = useReviewAction(id, actorId, true);
  if (decision) return <output className="mt-4 block rounded-lg border p-3 text-sm">{decision}</output>;
  return <form method="post" data-form-id="staff.review-edit-decision" className="mt-4 space-y-3 rounded-xl border bg-secondary/30 p-4 text-sm" onSubmit={async event => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (!(submitter instanceof HTMLButtonElement)) return;
    const publish = submitter.value === 'approve';
    const result = await send({kind: 'decision', publish, previous: draft.proposal, reason: new FormData(event.currentTarget).get('reason')});
    if (result?.saved) setDecision(publish ? 'Changes published. Refresh to see the updated review.' : 'Earlier wording kept. Decision saved.');
  }}>
    <h3 className="font-semibold">Buyer’s proposed changes</h3>
    {draft.newRating && <p className="font-semibold">New rating · {draft.newRating} out of 5</p>}
    <p className="font-medium">{draft.title || 'No title'}</p>
    <p className="whitespace-pre-wrap wrap-anywhere">{draft.body || 'No review text'}</p>
    <p>Check privacy and relevance. Publishing updates the review and starts a new helpful count. Photos and tags stay the same.</p>
    <label className="block">Reason for this decision<textarea required minLength={8} maxLength={1000} className={field} name="reason"/></label>
    <div className="flex flex-wrap gap-2">
      <button className={submit} value="approve" disabled={busy}>Publish changes</button>
      <button className="min-h-11 rounded-lg border bg-white px-3 font-semibold text-[#14213d]" value="keep" disabled={busy}>Keep current review</button>
    </div>
    {notice}
  </form>;
}
