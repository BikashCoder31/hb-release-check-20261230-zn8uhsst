import { productionActions, productionUpdate } from './custom-work';
import { readControl } from '../control-centre/access';
import { commandReceipt } from '../workflows/contracts';
import { offerGuard } from './offer-support';
import { publicPairs, topics, type Pair } from './question-contract';
import {
  consistentAnswer,
  independentReviewer,
  lastEvent,
  productSource,
  questionAuthority,
  subject,
  QuestionError,
  QuestionDenied,
  type QuestionActor,
  type Thread,
} from './question-source';

const stale =
  'This question changed. Refresh your questions to see the latest reply.';
const idPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function words(text: unknown) {
  if (
    typeof text !== 'string' ||
    text.trim().length < 5 ||
    text.length > 700 ||
    /[<>\p{Cc}\p{Cf}]/u.test(text)
  )
    throw new QuestionError('Use 5 to 700 characters on one line.', 400);
  if (/@|https?:|www\.|(?:\p{Nd}[\s()+.-]*){7}/iu.test(text))
    throw new QuestionError(
      'Leave out phone numbers, emails, links and account details.',
      400,
    );
  return text.trim();
}
function fields(body: Record<string, unknown>, allowed: string[]) {
  const keys = ['requestId', 'role', 'id', 'action', 'revision', ...allowed];
  if (Object.keys(body).some((k) => !keys.includes(k)))
    throw new QuestionError('Use only the fields shown for this step.', 400);
}
async function checkSharing(db: D1Database, t: Thread, now: number) {
  const [control, product] = await Promise.all([
    readControl(db, 'publicProductAnswers', t.seller, now),
    productSource(db, t.product, now),
  ]);
  if (
    !control.enabled ||
    !product ||
    product.seller !== t.seller ||
    product.owner !== t.owner ||
    product.version !== t.version
  )
    throw new QuestionError(
      'This answer cannot be shared now. Keep the conversation private.',
    );
  return [
    ...control.guards(),
    ...product.guards(),
    ...(await questionAuthority(db, { role: 'customer', id: t.customer })),
    ...(await questionAuthority(db, {
      role: 'seller',
      id: t.owner,
      sellerId: t.seller,
    })),
  ];
}

async function ask(
  db: D1Database,
  actor: QuestionActor,
  id: string,
  body: Record<string, unknown>,
  now: number,
) {
  fields(body, ['product', 'version', 'topic', 'quantity', 'message']);
  if (actor.role !== 'customer') throw new QuestionDenied();
  const { product, topic, quantity } = body;
  if (
    typeof product !== 'string' ||
    !product ||
    product.length > 191 ||
    (topic !== 'question' && topic !== 'custom' && topic !== 'bulk')
  )
    throw new QuestionError('Choose a product and a type of question.', 400);
  if (
    typeof quantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    quantity < (topic === 'bulk' ? 2 : 1) ||
    quantity > (topic === 'question' ? 1 : 9999)
  )
    throw new QuestionError(
      'Enter a whole number from ' + (topic === 'bulk' ? 2 : 1) + ' to 9999.',
      400,
    );
  const source = await productSource(db, product, now);
  if (!source || source.version !== body.version)
    throw new QuestionError('Open the current product before asking.');
  if (actor.id === source.owner)
    throw new QuestionDenied('You cannot ask your own shop.');
  const control = await readControl(
    db,
    topic === 'question' ? 'productQuestions' : 'productQuotes',
    source.seller,
    now,
  );
  if (!control.enabled)
    throw new QuestionError(
      topics[topic] + ' requests are paused for this shop.',
    );
  const value: Thread = {
    id,
    product,
    topic,
    customer: actor.id,
    owner: source.owner,
    seller: source.seller,
    version: source.version,
    name: source.name,
    message: words(body.message),
    quantity,
    reply: null,
    estimate: null,
    pair: null,
    status: 'private',
  };
  const limit = `(SELECT COUNT(*) FROM audit_logs a WHERE a.actor_id=? AND a.subject_type='product_question'
    AND a.action='product.question.ask' AND a.created_at>?)<20`;
  const throttle = [actor.id, now - 86400000];
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + limit)
      .bind(...throttle)
      .first())
  )
    throw new QuestionError(
      'You have sent 20 questions in the last 24 hours. Try again later.',
      429,
    );
  return {
    value,
    guards: [
      ...source.guards(),
      ...control.guards(),
      ...offerGuard(db, limit, throttle),
      ...(await questionAuthority(db, {
        role: 'seller',
        id: source.owner,
        sellerId: source.seller,
      })),
    ],
  };
}

async function update(
  db: D1Database,
  actor: QuestionActor,
  t: Thread,
  body: Record<string, unknown>,
  now: number,
) {
  const { action } = body;
  const guards: D1PreparedStatement[] = [];
  if (
    (actor.role === 'customer' && actor.id !== t.customer) ||
    (actor.role === 'seller' &&
      (actor.id !== t.owner || actor.sellerId !== t.seller))
  )
    throw new QuestionDenied();
  if (actor.role === 'staff') {
    const args = [t.product, actor.id, t.product, actor.id];
    if (
      actor.id === t.owner ||
      actor.id === t.customer ||
      !['pending', 'published'].includes(t.status) ||
      !(await db
        .prepare('SELECT 1 WHERE ' + independentReviewer())
        .bind(...args)
        .first())
    )
      throw new QuestionDenied();
    guards.push(...offerGuard(db, independentReviewer(), args));
  }
  if (typeof action === 'string' && productionActions.includes(action)) {
    fields(body, [
      'confirmed',
      ...(action === 'work.link' ? ['item'] : []),
      ...(['work.offer', 'work.change'].includes(action) ? ['spec'] : []),
    ]);
    return productionUpdate(db, actor, t, action, body, now, words);
  }
  if (action === 'answer' && actor.role === 'seller' && t.reply === null) {
    fields(body, ['reply', 'estimate', 'pair']);
    t.reply = words(body.reply);
    if (body.estimate !== null) {
      if (
        t.topic === 'question' ||
        typeof body.estimate !== 'number' ||
        !Number.isSafeInteger(body.estimate) ||
        body.estimate < 1 ||
        body.estimate > 99999999
      )
        throw new QuestionError(
          'Enter a whole amount in NPR or leave the estimate empty.',
          400,
        );
      t.estimate = body.estimate;
    }
    if (body.pair !== null) {
      if (
        t.topic !== 'question' ||
        typeof body.pair !== 'string' ||
        !Object.hasOwn(publicPairs, body.pair)
      )
        throw new QuestionError(
          'Choose one of the public answers or keep your reply private.',
          400,
        );
      guards.push(...(await checkSharing(db, t, now)));
      t.pair = body.pair as Pair;
      t.status = 'proposed';
    }
  } else if (t.pair && t.topic === 'question') {
    fields(body, []);
    if (
      action === 'consent' &&
      actor.role === 'customer' &&
      t.status === 'proposed'
    ) {
      guards.push(...(await checkSharing(db, t, now)));
      t.status = 'pending';
    } else if (
      action === 'publish' &&
      actor.role === 'staff' &&
      t.status === 'pending'
    ) {
      guards.push(...(await checkSharing(db, t, now)));
      guards.push(...(await consistentAnswer(db, t)));
      t.status = 'published';
    } else if (
      action === 'reject' &&
      actor.role === 'staff' &&
      t.status === 'pending'
    )
      t.status = 'rejected';
    else if (
      action === 'withdraw' &&
      ['proposed', 'pending', 'published'].includes(t.status)
    )
      t.status = 'withdrawn';
    else throw new QuestionDenied();
  } else throw new QuestionDenied();
  return { value: t, guards };
}

// Atomic compare-and-append. A replay cannot send another question or put a
// withdrawn answer back online. The response never returns a raw receipt.
export async function saveQuestion(
  db: D1Database,
  actor: QuestionActor,
  body: Record<string, unknown>,
  now = Date.now(),
) {
  const { id, revision, requestId, action } = body;
  if (
    typeof id !== 'string' ||
    !idPattern.test(id) ||
    typeof requestId !== 'string' ||
    !idPattern.test(requestId) ||
    typeof action !== 'string' ||
    ![
      'ask',
      'answer',
      'consent',
      'publish',
      'reject',
      'withdraw',
      ...productionActions,
    ].includes(action) ||
    (action === 'ask'
      ? revision !== null
      : typeof revision !== 'string' || !idPattern.test(revision))
  )
    throw new QuestionError('Open the question again.', 400);
  if (body.role !== actor.role) throw new QuestionDenied();
  const authority = await questionAuthority(db, actor);
  const head = await db
    .prepare(
      'SELECT id,created_at AS at,command_result_json AS data ' + lastEvent,
    )
    .bind(id)
    .first<{ id: string; at: number; data: string }>();
  const context = {
    actorId: actor.id,
    expectedRevision: revision as string | null,
    requestId,
    now: Math.max(now, (head?.at ?? 0) + 1),
  };
  const receipt = () =>
    commandReceipt(
      db,
      context,
      {
        action: 'product.question.' + action,
        subjectType: subject,
        subjectId: id,
      },
      body,
    ).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes('already used'))
        throw new QuestionError(stale);
      throw error;
    });
  const attempt = await receipt();
  if (attempt.replayed) return;
  if ((head?.id ?? null) !== revision) throw new QuestionError(stale);
  const { value, guards } = head
    ? await update(db, actor, JSON.parse(head.data) as Thread, body, now)
    : await ask(db, actor, id, body, now);
  // Approval and consent history refers to the exact public pair only.
  // Keep the private exchange out of every moderation receipt.
  if (action !== 'ask' && action !== 'answer' && !action.startsWith('work.')) {
    delete value.message;
    delete value.reply;
    delete value.estimate;
    delete value.quantity;
  }
  try {
    await db.batch([
      ...authority,
      ...guards,
      ...offerGuard(db, `COALESCE((SELECT id ${lastEvent}),'')=?`, [
        id,
        revision ?? '',
      ]),
      attempt.insert(value),
    ]);
  } catch (error) {
    if ((await receipt()).replayed) return;
    if (/constraint|conflict|guard/i.test(String(error)))
      throw new QuestionError(stale);
    throw error;
  }
}
