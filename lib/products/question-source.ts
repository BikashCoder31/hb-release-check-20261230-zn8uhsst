import { productionView } from './custom-work';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { activePayoutSuperAdminSql as activeSuperAdmin } from '../payments/payout-actor-scope';
import { publicProductVisibility } from './eligibility';
import { offerGuard } from './offer-support';
import {
  publicPairs,
  type QuestionItem,
  type QuestionCard,
  type QuestionPage,
  type Reader,
} from './question-contract';
import { publicProductName } from './truthful-presentation';

export class QuestionError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
export class QuestionDenied extends QuestionError {
  constructor(message = 'Open a question from your own account.') {
    super(message, 403);
  }
}
export type QuestionActor = { role: Reader; id: string; sellerId?: string };
export type Thread = Omit<
  QuestionItem,
  'revision' | 'at' | 'canShare' | 'reviewHref' | 'production'
> & {
  work?: import('./question-contract').Production;
  customer: string;
  owner: string;
  seller: string;
  product: string;
  version: string;
};
export const subject = 'product_question';
export const lastEvent = `FROM audit_logs WHERE subject_type='product_question' AND subject_id=? ORDER BY created_at DESC,id DESC LIMIT 1`;
const activeUser = `EXISTS(SELECT 1 FROM users u JOIN user_roles r ON r.user_id=u.id WHERE u.id=? AND u.status='active' AND r.role='customer')`;
const currentOwner = (
  clock: string,
) => `EXISTS(SELECT 1 FROM seller_profiles s JOIN users u ON u.id=s.user_id
  LEFT JOIN seller_participation_profiles part ON part.seller_id=s.id WHERE s.id=? AND s.user_id=? AND u.status='active'
  AND ((s.status='approved' AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role='seller'))
    OR (part.participation_route='managed_maker' AND part.application_stage IN ('active','approved_for_activation')
      AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role='customer')))
  AND NOT EXISTS(SELECT 1 FROM seller_restrictions r WHERE r.seller_id=s.id AND
    (r.mode='disabled' OR (r.mode='suspended' AND r.suspended_until>${clock}))))`;
export async function questionAuthority(db: D1Database, actor: QuestionActor) {
  if (actor.role === 'staff')
    return (
      await staffMutationGuard(db, actor.id, 'product.review', QuestionDenied)
    ).statements;
  const predicate =
    actor.role === 'customer'
      ? activeUser
      : currentOwner(checkoutCommitClock(db));
  const values =
    actor.role === 'customer' ? [actor.id] : [actor.sellerId ?? '', actor.id];
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + predicate)
      .bind(...values)
      .first())
  )
    throw new QuestionDenied();
  return offerGuard(db, predicate, values);
}

const sourceFrom = `FROM products p JOIN seller_profiles s ON s.id=p.seller_id
  LEFT JOIN product_publication_heads h ON h.product_id=p.id WHERE p.id=?`;
const edition =
  'COALESCE(h.current_publication_id, CAST(p.updated_at AS CHAR))';
export async function productSource(
  db: D1Database,
  productId: string,
  now: number,
) {
  const visible = publicProductVisibility('p', now);
  const item = await db
    .prepare(
      `SELECT p.name_en AS name,p.made_to_order AS madeToOrder,s.user_id AS owner,p.seller_id AS seller,${edition} AS version ${sourceFrom} AND ${visible}`,
    )
    .bind(productId)
    .first<{
      name: string;
      madeToOrder: number | null;
      owner: string;
      seller: string;
      version: string;
    }>();
  if (!item) return null;
  return {
    ...item,
    name: publicProductName(item.name),
    guards: () =>
      offerGuard(
        db,
        `EXISTS(SELECT 1 ${sourceFrom} AND s.user_id=? AND s.id=? AND ${edition}=? AND ${visible})`,
        [productId, item.owner, item.seller, item.version],
      ),
  };
}

export function questionField(db: D1Database, field: keyof Thread) {
  const fn =
    (db as D1Database & { dialect?: string }).dialect === 'mariadb'
      ? 'JSON_VALUE'
      : 'json_extract';
  return `${fn}(a.command_result_json,'$.${field}')`;
}
const latest = `FROM audit_logs a WHERE a.subject_type='product_question'
 AND NOT EXISTS(SELECT 1 FROM audit_logs b WHERE b.subject_type=a.subject_type AND b.subject_id=a.subject_id
   AND (b.created_at>a.created_at OR (b.created_at=a.created_at AND b.id>a.id)))`;

// Two people may agree to the same public answer. Never show conflicting
// answers to a single question about the same published product.
export async function consistentAnswer(db: D1Database, t: Thread) {
  if (!t.pair || !Object.hasOwn(publicPairs, t.pair))
    throw new QuestionDenied();
  const title = publicPairs[t.pair][0];
  const others = Object.entries(publicPairs)
    .filter(([key, pair]) => key !== t.pair && pair[0] === title)
    .map(([key]) => key);
  if (!others.length) return [];
  const field = (key: keyof Thread) => questionField(db, key);
  const predicate = `NOT EXISTS(SELECT 1 ${latest} AND ${field('product')}=? AND ${field('version')}=?
     AND ${field('status')}='published' AND ${field('pair')} IN (${others.map(() => '?').join(',')}))`;
  const values = [t.product, t.version, ...others];
  if (
    !(await db
      .prepare('SELECT 1 WHERE ' + predicate)
      .bind(...values)
      .first())
  )
    throw new QuestionError(
      'A different answer is already public. Check the product and stop sharing the old answer first.',
    );
  return offerGuard(db, predicate, values);
}

export async function questionCard(
  db: D1Database,
  productId: string,
  customer: string | null,
  now = Date.now(),
): Promise<QuestionCard | null> {
  const product = await productSource(db, productId, now);
  if (!product) return null;
  const { seller, owner, version } = product;
  const [open, quotes, share] = await Promise.all(
    (
      ['productQuestions', 'productQuotes', 'publicProductAnswers'] as const
    ).map((key) => readControl(db, key, seller, now)),
  );
  if (!open.enabled) return null;
  const field = (name: keyof Thread) => questionField(db, name);
  // Return a distinct set of fixed codes. The public query never selects the
  // private request, reply, quote, participant names, ids or dates.
  const approved = share.enabled
    ? (
        await db
          .prepare(`SELECT DISTINCT ${field('pair')} AS pair ${latest}
    AND ${field('product')}=? AND ${field('seller')}=? AND ${field('owner')}=? AND ${field('version')}=?
    AND ${field('status')}='published' AND ${field('topic')}='question'
    AND EXISTS(SELECT 1 FROM users u JOIN user_roles r ON r.user_id=u.id WHERE u.id=${field('customer')}
       AND u.status='active' AND r.role='customer') ORDER BY pair`)
          .bind(productId, seller, owner, version)
          .all<{ pair: NonNullable<QuestionItem['pair']> }>()
      ).results
        .map((row) => row.pair)
        .filter((key) => Object.hasOwn(publicPairs, key))
    : [];
  return {
    productId,
    version,
    quotes: quotes.enabled,
    own: customer === owner,
    approved,
  };
}

// The inbox and the saved decision use the same party limits. Only Super
// Admin can moderate a fixed answer from a conversation they took part in.
export function questionReviewer(db: D1Database, actorId: string, thread?: Thread) {
  const field = (key: keyof Thread) => thread ? '?' : questionField(db, key);
  const product = field('product');
  const predicate = `(${activeSuperAdmin('?')} OR (
    ${field('customer')}<>? AND ${field('owner')}<>?
    AND NOT EXISTS(SELECT 1 FROM product_publication_links l JOIN product_intake_drafts d ON d.id=l.draft_id
      WHERE l.product_id=${product} AND d.owner_id=?)
    AND NOT EXISTS(SELECT 1 FROM products p JOIN seller_profiles s ON s.id=p.seller_id
      WHERE p.id=${product} AND s.user_id=?)))`;
  const values = thread
    ? [actorId, thread.customer, actorId, thread.owner, actorId, thread.product, actorId, thread.product, actorId]
    : [actorId, actorId, actorId, actorId, actorId];
  return { predicate, values };
}
export async function inbox(
  db: D1Database,
  actor: QuestionActor,
  page: number,
): Promise<QuestionPage> {
  if (!Number.isInteger(page) || page < 1 || page > 100000)
    throw new QuestionError('Choose a page of questions.', 400);
  await questionAuthority(db, actor);
  const field = (name: keyof Thread) => questionField(db, name);
  const reviewer = questionReviewer(db, actor.id);
  const scope =
    actor.role === 'customer'
      ? `HEX(${field('customer')})=HEX(?)`
      : actor.role === 'seller'
        ? `HEX(${field('owner')})=HEX(?) AND HEX(${field('seller')})=HEX(?)`
        : `${field('status')} IN ('pending','published') AND ${reviewer.predicate}`;
  const ids =
    actor.role === 'customer'
      ? [actor.id]
      : actor.role === 'seller'
        ? [actor.id, actor.sellerId]
        : reviewer.values;
  // Moderation receipts contain no private content. Only a party to the
  // exchange may read the original messages, even after withdrawing consent.
  const exchange =
    actor.role === 'staff'
      ? 'NULL'
      : `(SELECT e.command_result_json FROM audit_logs e
      WHERE e.subject_type=a.subject_type AND e.subject_id=a.subject_id
        AND e.action IN ('product.question.ask','product.question.answer')
      ORDER BY e.created_at DESC,e.id DESC LIMIT 1)`;
  const rows = (
    await db
      .prepare(`SELECT a.id AS revision,a.created_at AS at,a.command_result_json AS data,${exchange} AS dialogue ${latest} AND ${scope}
     ORDER BY a.created_at DESC,a.id DESC LIMIT 11 OFFSET ?`)
      .bind(...ids, (page - 1) * 10)
      .all<{
        revision: string;
        at: number;
        data: string;
        dialogue: string | null;
      }>()
  ).results;
  const items = await Promise.all(
    rows
      .slice(0, 10)
      .map(async ({ at, revision, data, dialogue }): Promise<QuestionItem> => {
        const v = JSON.parse(data) as Thread;
        const { id, name, topic, pair, status } = v;
        const { message, reply, quantity, estimate } = dialogue
          ? (JSON.parse(dialogue) as Thread)
          : {};
        const current =
          topic === 'question' &&
          (await readControl(db, 'publicProductAnswers', v.seller)).enabled
            ? await productSource(db, v.product, Date.now())
            : null;
        const canShare = Boolean(
          current &&
          current.owner === v.owner &&
          current.seller === v.seller &&
          current.version === v.version,
        );
        const shared = {
          id,
          name,
          topic,
          pair,
          status,
          revision,
          at,
          canShare,
        };
        return actor.role === 'staff'
          ? {
              ...shared,
              reviewHref: '/admin/products/' + encodeURIComponent(v.product),
            }
          : {
              ...shared,
              message,
              reply,
              quantity,
              estimate,
              ...(topic === 'custom' && reply && estimate
                ? { production: await productionView(db, actor, v) }
                : {}),
            };
      }),
  );
  return { items, more: rows.length > 10, page };
}
