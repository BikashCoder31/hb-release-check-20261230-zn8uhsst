'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { useBrowserReady } from '@/hooks/use-browser-ready';
import { sellerTaskTimestamp } from '@/lib/seller/task-presentation';
import {
  publicPairs,
  topics,
  type Pair,
  type QuestionCard,
  type QuestionItem,
  type QuestionPage,
  type Reader,
  type Topic,
} from '@/lib/products/question-contract';

const endpoint = '/api/product-questions';
const primary =
  'min-h-11 rounded-xl bg-[#a8232e] px-4 py-2 font-semibold text-white disabled:opacity-60';
const secondary =
  'min-h-11 rounded-xl border border-[#d7c7ad] bg-white px-4 py-2 font-semibold text-[#14213d] disabled:opacity-60';
const field =
  'mt-1 block min-h-11 w-full min-w-0 rounded-xl border border-[#d7c7ad] bg-white px-3 py-2 text-base font-normal text-[#14213d]';
const hint = 'Leave out names, addresses, phone numbers and payment details.';
const quoteHint =
  'An estimate is a guide only. It does not place an order, hold stock or take payment.';
const actionHeaders = (actor: string) => ({
  'x-hastabazaar-actor': actor,
  'Content-Type': 'application/json',
});
const inboxPath = '/account#product-questions';

async function send(
  actor: string,
  role: Reader,
  body: Record<string, unknown>,
) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: actionHeaders(actor),
    credentials: 'same-origin',
    body: JSON.stringify({ ...body, role }),
  });
  const result = (await response.json()) as { ok?: boolean; error?: string };
  if (!response.ok || result.ok !== true)
    throw new Error(
      result.error ?? 'Refresh your questions to see what was saved.',
    );
}

function AskForm({ actor, card }: { actor: string; card: QuestionCard }) {
  const ready = useBrowserReady();
  const [topic, setTopic] = useState<Topic>('question');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  async function ask(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const body = {
      topic,
      product: card.productId,
      version: card.version,
      message: data.get('message'),
      quantity: Number(data.get('quantity') ?? 1),
    };
    const key = JSON.stringify(body);
    if (attempt.current?.key !== key)
      attempt.current = { key, id: crypto.randomUUID() };
    const { id } = attempt.current;
    setError('');
    setBusy(true);
    try {
      await send(actor, 'customer', {
        ...body,
        id,
        requestId: id,
        action: 'ask',
        revision: null,
      });
      setSent(true);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Check your questions before sending again.',
      );
    } finally {
      setBusy(false);
    }
  }
  // Before hydration a native GET would put the buyer's private text in the URL.
  if (!ready)
    return <output>Loading the private question form…</output>;
  if (sent)
    return (
      <output className="block rounded-xl bg-secondary p-4">
        Sent privately. Look for the shop’s reply under{' '}
        <Link className="font-semibold underline" href={inboxPath}>
          Product questions in your account
        </Link>
        .
      </output>
    );
  return (
    <details className="max-w-xl rounded-2xl border bg-card px-4">
      <summary className="min-h-12 cursor-pointer py-3 font-semibold">
        Ask the shop in private
      </summary>
      <form
        data-form-id="customer.product-question"
        method="post"
        className="space-y-4 pb-4 text-sm"
        onSubmit={ask}
      >
        {card.quotes && (
          <label className="block font-semibold">
            What do you need?
            <select
              className={field}
              name="topic"
              value={topic}
              onChange={(event) => setTopic(event.target.value as Topic)}
            >
              {Object.entries(topics).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {topic !== 'question' && (
          <>
            <label className="block font-semibold">
              How many items?
              <input
                key={topic}
                name="quantity"
                type="number"
                min={topic === 'bulk' ? 2 : 1}
                max={9999}
                required
                defaultValue={topic === 'bulk' ? 2 : 1}
                className={field}
              />
            </label>
            <p>{quoteHint}</p>
          </>
        )}
        <label className="block font-semibold">
          Your message
          <input
            name="message"
            className={field}
            minLength={5}
            maxLength={700}
            required
            aria-describedby="question-privacy"
          />
        </label>
        <p id="question-privacy">
          Only you and the shop can read this conversation. {hint}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap items-center gap-4">
          <button className={primary} type="submit" disabled={busy}>
            {busy
              ? 'Sending…'
              : topic === 'question'
                ? 'Send private question'
                : 'Ask for an estimate'}
          </button>
          <Link href={inboxPath} className="underline">
            My questions
          </Link>
        </div>
      </form>
    </details>
  );
}

export function ProductQuestions({
  card,
  actor,
  signIn,
}: {
  card: QuestionCard;
  actor: string | null;
  signIn: string;
}) {
  return (
    <section
      className="mt-12 space-y-4 border-t pt-8"
      aria-labelledby="product-questions-title"
    >
      <h2 id="product-questions-title" className="font-heading text-3xl">
        Questions about this item
      </h2>
      {card.approved.length > 0 && (
        <div className="max-w-2xl divide-y">
          {card.approved.map((pair) => (
            <details key={pair} className="py-2">
              <summary className="cursor-pointer py-2 font-semibold">
                {publicPairs[pair][0]}
              </summary>
              <p className="pb-2">{publicPairs[pair][1]}</p>
            </details>
          ))}
        </div>
      )}
      {card.own ? (
        <Link href="/seller#product-questions" className="section-link">
          Read shop questions
        </Link>
      ) : actor ? (
        <AskForm
          key={JSON.stringify([actor, card.productId, card.version])}
          actor={actor}
          card={card}
        />
      ) : (
        <Link className="section-link" href={signIn}>
          Sign in to ask the shop in private
        </Link>
      )}
    </section>
  );
}

const statusText = {
  private: 'Private',
  proposed: 'Waiting for the buyer’s permission',
  pending: 'Waiting for a staff check',
  published: 'Approved for sharing',
  withdrawn: 'Sharing stopped',
  rejected: 'Kept private by staff',
};
type Act = (
  item: QuestionItem,
  action: string,
  values?: Record<string, unknown>,
) => Promise<void>;
function Answer({
  question,
  busy,
  act,
}: {
  question: QuestionItem;
  busy: boolean;
  act: Act;
}) {
  const [pair, setPair] = useState<Pair | ''>('');
  return (
    <form
      data-form-id="seller.product-answer"
      className="min-w-0 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void act(question, 'answer', {
          reply: data.get('reply'),
          estimate: data.get('estimate') ? Number(data.get('estimate')) : null,
          pair: pair || null,
        });
      }}
    >
      <label className="block font-semibold">
        Your private reply
        <input
          name="reply"
          required
          minLength={5}
          maxLength={700}
          className={field}
        />
      </label>
      <p>{hint}</p>
      {question.topic !== 'question' && (
        <>
          <label className="block font-semibold">
            Estimated total in NPR (optional)
            <input
              name="estimate"
              className={field}
              type="number"
              min={1}
              max={99999999}
            />
          </label>
          <p>{quoteHint}</p>
        </>
      )}
      {question.canShare && (
        <>
          <label className="block font-semibold">
            Offer a public answer (optional)
            <select
              className={field}
              name="pair"
              value={pair}
              onChange={(event) => setPair(event.target.value as Pair | '')}
            >
              <option value="">Keep this private</option>
              {Object.entries(publicPairs).map(([id, text]) => (
                <option key={id} value={id}>
                  {text[1]}
                </option>
              ))}
            </select>
          </label>
          {pair && (
            <div className="rounded-xl bg-secondary p-3">
              <p className="font-semibold">{publicPairs[pair][0]}</p>
              <p>{publicPairs[pair][1]}</p>
              <p className="mt-2">
                Only these two lines may appear, after the buyer and staff
                agree. Your reply stays private.
              </p>
            </div>
          )}
        </>
      )}
      <button className={primary} type="submit" disabled={busy}>
        {pair ? 'Reply and suggest public answer' : 'Send private reply'}
      </button>
    </form>
  );
}
const workNotices: Record<string, string> = {
  'work.offer': 'Design sent. The buyer can now check it.',
  'work.link': 'Sent to the shop. Packing will wait for an answer.',
  'work.start': 'Work started. Follow the agreed design.',
  'work.stop': 'Custom work closed. Any original order stays in place.',
  'work.retract': 'Suggested change withdrawn. Keep the agreed design.',
  'work.change': 'Change sent. Wait for the other person to agree.',
  'work.accept': 'Both people agreed to the new design.',
  'work.decline': 'The original design still applies.',
  'work.quality': 'Check the finished item before packing.',
  'work.pass': 'Quality check saved. Continue to packing in Orders.',
  'work.redo': 'Work reopened. Fix the item before checking it again.',
};

function CustomWork({
  item,
  role,
  act,
  busy,
}: {
  item: QuestionItem;
  role: Reader;
  act: Act;
  busy: boolean;
}) {
  const [choice, setChoice] = useState('');
  const [itemId, setItemId] = useState('');
  const view = item.production;
  if (!view || role === 'staff') return null;
  const { open, work, choices } = view;
  const seller = role === 'seller';
  if (!work && !seller) return null;
  const stage = work?.stage;
  const offer = stage === 'offered';
  const selected = choices?.find((row) => row.id === itemId);
  const hours = work ? (work.responseHours ?? 24) : (view.responseHours ?? 24);
  const wait = hours + (hours === 1 ? ' hour' : ' hours');
  const actions: [string, string, string][] = [];
  if (!work && open)
    actions.push([
      'work.offer',
      'Offer a design',
      'The buyer can link one matching paid item. You will have ' +
        wait +
        ' to accept it. The price and delivery date stay the same.',
    ]);
  if (offer && open && !seller && choices?.length)
    actions.push([
      'work.link',
      'Check and link my item',
      'I agree to this exact design. Packing will wait up to ' +
        wait +
        ' for the shop. This takes no new payment.',
    ]);
  if (stage === 'requested' && seller && open)
    actions.push([
      'work.start',
      'Accept and start work',
      'I can make this design for the saved price and on time. Packing must wait for the final check.',
    ]);
  if (stage === 'requested' || offer)
    actions.push([
      'work.stop',
      seller ? 'Decline custom work' : 'Withdraw custom work',
      'This stops the design request. It keeps the original order and payment.',
    ]);
  if (stage === 'making') {
    if (seller)
      actions.push([
        'work.quality',
        'Check the finished item',
        'I have finished making this item. I will check it against the agreed design.',
      ]);
    if (open)
      actions.push([
        'work.change',
        'Suggest a design change',
        'The other person must agree first. The price, quantity and delivery date stay the same.',
      ]);
  }
  if (stage === 'change' && work?.pending?.by === role)
    actions.push([
      'work.retract',
      'Withdraw suggested change',
      'Keep the last agreed design. Work can continue without waiting for a reply.',
    ]);
  if (stage === 'change' && work?.pending?.by !== role) {
    actions.push(
      [
        'work.accept',
        'Accept new design',
        'The new design will replace the earlier one at the same price.',
      ],
      [
        'work.decline',
        'Keep agreed design',
        'Work will continue with the earlier design.',
      ],
    );
  }
  if (seller && stage === 'quality')
    actions.push(
      [
        'work.pass',
        'Ready for packing',
        'I checked the design, count and condition. Packing can continue. This does not book a pickup.',
      ],
      [
        'work.redo',
        'Needs more work',
        'Fix the item and check it again before packing.',
      ],
    );
  const pending = actions.find(([key]) => choice === key);
  const needsSpec = choice === 'work.offer' || choice === 'work.change';
  return (
    <section
      className="space-y-3 rounded-xl bg-[#f8f4ec] p-3"
      aria-label="Custom work"
    >
      <h4 className="font-bold">Custom work</h4>
      {work && (
        <p>
          <strong>{offer ? 'Proposed design' : 'Design'}</strong> ·{' '}
          {work.design}
        </p>
      )}
      {work?.agreed && (
        <p>
          Order {work.agreed.order} · {work.agreed.sku} · NPR{' '}
          {work.agreed.amount / 100} for the item total
        </p>
      )}
      {work?.changes ? <p>Agreed changes · {work.changes}</p> : null}
      {stage === 'requested' && !open && (
        <p>
          New work is paused. You can close this request and keep the original
          order.
        </p>
      )}
      {stage === 'requested' && work?.agreed && (
        <p>
          The shop has until {sellerTaskTimestamp(work.agreed.deadline)} Nepal
          time to accept. Otherwise the original order continues.
        </p>
      )}
      {stage === 'making' && (
        <p>The shop is making the item. Packing waits for a quality check.</p>
      )}
      {stage === 'change' && work?.pending && (
        <p>
          New design from{' '}
          {work.pending.by === role ? 'you' : seller ? 'the buyer' : 'the shop'}{' '}
          · {work.pending.design}. Waiting for{' '}
          {work.pending.by === 'seller' ? 'the buyer' : 'the shop'} to decide.
        </p>
      )}
      {stage === 'quality' && (
        <p>Check the design, count and condition before packing.</p>
      )}
      {stage === 'checked' && (
        <p>Quality check passed. Follow packing and delivery in Orders.</p>
      )}
      {(stage === 'expired' || stage === 'closed') && (
        <p>
          Custom work {stage === 'expired' ? 'expired' : 'closed'}. Check the
          original order in Orders.
        </p>
      )}
      {offer && !open && (
        <p>
          New links are paused or the listing has changed. You can still close
          this request.
        </p>
      )}
      {offer && open && !seller && !choices?.length && (
        <p>
          No matching paid item yet. We can link a made-to-order item after the
          shop receives a confirmed bank order at this quantity and price.
          Delivery and fees are separate. Ask for help with an existing order
          before paying again.
        </p>
      )}
      {offer && open && !seller && !!choices?.length && (
        <label className="block">
          Choose your paid item
          <select
            className={field}
            value={itemId}
            disabled={busy}
            onChange={(e) => {
              setChoice('');
              setItemId(e.target.value);
            }}
          >
            <option value="">Choose an order</option>
            {choices.map((row) => (
              <option key={row.id} value={row.id}>
                {row.order} · {row.sku} · NPR {row.amount / 100}
              </option>
            ))}
          </select>
        </label>
      )}
      {pending ? (
        <form
          key={choice}
          className="space-y-3"
          data-form-id={seller ? 'seller.custom-work' : 'customer.custom-work'}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void act(item, choice, {
              confirmed: true,
              ...(needsSpec ? { spec: data.get('spec') } : {}),
              ...(choice === 'work.link' ? { item: itemId } : {}),
            });
          }}
        >
          <p className="font-semibold">{pending[1]}</p>
          {needsSpec && (
            <label className="block">
              Write the full design
              <input
                name="spec"
                className={field}
                minLength={5}
                maxLength={700}
                required
                defaultValue={work?.design ?? ''}
              />
              <span className="mt-1 block">
                For example, two blue lines around the rim. {hint}
              </span>
            </label>
          )}
          {choice === 'work.link' && selected && (
            <p>
              {selected.order} · {selected.sku} · NPR {selected.amount / 100}
            </p>
          )}
          <label className="flex min-h-11 items-start gap-2">
            <input
              className="size-5 shrink-0"
              type="checkbox"
              required
              name="confirmed"
            />
            {pending[2]}
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={primary} disabled={busy}>
              Confirm my choice
            </button>
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={() => setChoice('')}
            >
              Go back
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {actions.map(([key, label], index) => (
            <button
              key={key}
              className={index ? secondary : primary}
              type="button"
              disabled={busy || (key === 'work.link' && !selected)}
              onClick={() => setChoice(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
function Item({
  item,
  audience: role,
  act,
  busy,
}: {
  item: QuestionItem;
  audience: Reader;
  act: Act;
  busy: boolean;
}) {
  const shareable =
    item.pair && ['proposed', 'pending', 'published'].includes(item.status);
  return (
    <article className="min-w-0 space-y-3 rounded-xl border bg-white p-4 text-sm text-[#14213d] [overflow-wrap:anywhere]">
      <h3 className="text-base font-semibold">{item.name}</h3>
      {item.reviewHref && (
        <Link className="underline" href={item.reviewHref}>
          Check product details
        </Link>
      )}
      <p>
        {topics[item.topic]} · {sellerTaskTimestamp(item.at)} Nepal time
      </p>
      {role !== 'staff' && (
        <>
          {item.topic !== 'question' && (
            <p>Quantity requested · {item.quantity}</p>
          )}
          <p>
            <strong>Buyer</strong> · {item.message}
          </p>
          {item.reply ? (
            <p>
              <strong>Shop</strong> · {item.reply}
            </p>
          ) : role === 'customer' ? (
            <p>Waiting for the shop to reply.</p>
          ) : (
            <Answer question={item} busy={busy} act={act} />
          )}
          {item.estimate && (
            <p>
              Estimated total · NPR {item.estimate.toLocaleString('en-NP')}.{' '}
              {quoteHint}
            </p>
          )}
        </>
      )}
      {item.production && (
        <CustomWork item={item} role={role} act={act} busy={busy} />
      )}
      {item.pair && (
        <div className="space-y-2 rounded-xl bg-[#f8f6ef] p-3">
          <p className="font-semibold">{statusText[item.status]}</p>
          <p>{publicPairs[item.pair][0]}</p>
          <p>{publicPairs[item.pair][1]}</p>
          {shareable && !item.canShare && (
            <p>Sharing is paused. This answer stays hidden.</p>
          )}
          {role === 'customer' && item.status === 'proposed' && (
            <p>
              Only these two lines may appear on the product page after a staff
              check. Your name and messages stay private.
            </p>
          )}
          {role === 'staff' && item.status === 'pending' && (
            <p>
              The shop and buyer agreed to these lines. Check them against the
              product before publishing.
            </p>
          )}
          {shareable && (
            <div className="flex flex-wrap gap-2">
              {role === 'customer' &&
                item.status === 'proposed' &&
                item.canShare && (
                  <button
                    type="button"
                    className={primary}
                    disabled={busy}
                    onClick={() => void act(item, 'consent')}
                  >
                    Allow these lines
                  </button>
                )}
              {role === 'staff' &&
                item.status === 'pending' &&
                item.canShare && (
                  <button
                    type="button"
                    className={primary}
                    disabled={busy}
                    onClick={() => void act(item, 'publish')}
                  >
                    Publish answer
                  </button>
                )}
              <button
                type="button"
                className={secondary}
                disabled={busy}
                onClick={() =>
                  void act(
                    item,
                    role === 'staff' && item.status === 'pending'
                      ? 'reject'
                      : 'withdraw',
                  )
                }
              >
                {item.status === 'published' ? 'Stop sharing' : 'Keep private'}
              </button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function QuestionInbox({
  actor,
  audience: role,
}: {
  actor: string;
  audience: Reader;
}) {
  const [state, setState] = useState<QuestionPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function load(page: number) {
    const response = await fetch(endpoint + '?role=' + role + '&page=' + page, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: actionHeaders(actor),
    });
    const result = (await response.json()) as QuestionPage & { error?: string };
    if (!response.ok || !Array.isArray(result.items))
      throw new Error(result.error ?? 'Refresh to see your questions.');
    setState(result);
  }
  async function refresh(page: number) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await load(page);
    } catch (cause) {
      setState(null);
      setError(
        cause instanceof Error
          ? cause.message
          : 'Refresh to see your questions.',
      );
    } finally {
      setBusy(false);
    }
  }
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const jump = () => {
      if (details.current && window.location.hash === '#product-questions') {
        details.current.open = true;
        details.current.scrollIntoView({ block: 'start' });
      }
    };
    jump();
    window.addEventListener('hashchange', jump);
    return () => window.removeEventListener('hashchange', jump);
  }, []);
  const pendingAction = useRef<{ key: string; requestId: string } | null>(null);
  const act: Act = async (item, action, values = {}) => {
    if (busy) return;
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const key = JSON.stringify([
        actor,
        role,
        item.id,
        item.revision,
        action,
        values,
      ]);
      if (pendingAction.current?.key !== key)
        pendingAction.current = { key, requestId: crypto.randomUUID() };
      await send(actor, role, {
        ...values,
        id: item.id,
        revision: item.revision,
        requestId: pendingAction.current.requestId,
        action,
      });
      setMessage(
        workNotices[action] ??
          (action === 'answer'
            ? 'Reply sent privately.'
            : action === 'publish'
              ? 'Answer approved.'
              : action === 'consent'
                ? 'Sent for a staff check.'
                : 'The answer stays private.'),
      );
      await load(1);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Refresh to see the latest details.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <details
      id="product-questions"
      ref={details}
      className="min-w-0 scroll-mt-24 rounded-2xl border bg-card px-4"
      onToggle={(event) => {
        if (event.currentTarget.open) void refresh(1);
      }}
    >
      <summary className="min-h-12 cursor-pointer py-3 font-semibold">
        {role === 'staff'
          ? 'Review public product answers'
          : 'Product questions'}
      </summary>
      <div className="min-w-0 space-y-3 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>
            {role === 'staff'
              ? 'Only lines agreed by the buyer and shop appear here.'
              : 'Your product questions and estimates are private.'}
          </p>
          <button
            type="button"
            className="min-h-11 underline"
            disabled={busy}
            onClick={() => void refresh(state?.page ?? 1)}
          >
            Refresh questions
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {message && <output>{message}</output>}
        {busy && !state && <output>Loading questions…</output>}
        {state?.items.length === 0 && (
          <p>
            {role === 'staff'
              ? 'No public answers to check.'
              : 'No questions yet.'}
          </p>
        )}
        {state?.items.map((item) => (
          <Item
            key={item.revision}
            item={item}
            audience={role}
            act={act}
            busy={busy}
          />
        ))}
        {state && (
          <div className="flex flex-wrap gap-3">
            {state.page > 1 && (
              <button
                className={secondary}
                type="button"
                disabled={busy}
                onClick={() => void refresh(state.page - 1)}
              >
                Newer questions
              </button>
            )}
            {state.more && (
              <button
                className={secondary}
                type="button"
                disabled={busy}
                onClick={() => void refresh(state.page + 1)}
              >
                Older questions
              </button>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
