import {
  assertCurrentCustomerScope,
  CURRENT_CUSTOMER_ROLE_SQL,
} from '../auth/customer-scope';
import { readControl, showControl } from '../control-centre/access';
import type { WishlistProductRow } from '../db/repositories/customers';
import { digestFormRequest } from '../forms/client-submission';
import { publicProductVisibility } from '../products/eligibility';
import { offerGuard } from '../products/offer-support';

export class CollectionError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
type Receipt = {
  id: string;
  item: string;
  label: string;
  kind: string;
  at: number;
};
const conflict = 'Your saved items changed. Refresh the page to check them.';
const own = `FROM notification_messages WHERE recipient_user_id=? AND HEX(recipient_user_id)=HEX(?)
  AND audience_role='customer' AND channel='in_app' AND related_type='saved_collection'
  AND template_key IN ('collection.moved','collection.removed')`;
const latest =
  own + ' AND related_id=? ORDER BY created_at DESC,id DESC LIMIT 1';
const fields =
  'id,related_id AS item,body_en AS label,template_key AS kind,created_at AS at';
const labelOf = (row?: Receipt | null) =>
  row?.kind === 'collection.moved' ? row.label : '';
// A new heart after removal is a new saved item. Never pick up its old collection.
const itemKey = (actor: string, product: string, savedAt: number) =>
  digestFormRequest([actor, product, savedAt]);

export async function savedCollections(
  db: D1Database,
  actor: string,
  items: readonly WishlistProductRow[],
) {
  await assertCurrentCustomerScope(db, actor);
  const [enabled, rows] = await Promise.all([
    showControl(db, 'buyerCollections'),
    db
      .prepare(`SELECT id,item,label,kind,at FROM (
      SELECT ${fields},ROW_NUMBER() OVER(PARTITION BY related_id ORDER BY created_at DESC,id DESC) AS position_in_list
      ${own}) receipts WHERE position_in_list=1`)
      .bind(actor, actor)
      .all<Receipt>(),
  ]);
  const current = new Map(rows.results.map((row) => [row.item, row]));
  const groups = new Map<string, WishlistProductRow[]>();
  const revisions = new Map<string, string | null>();
  const keys = await Promise.all(
    items.map((row) => itemKey(actor, row.id, row.savedAt)),
  );
  items.forEach((item, index) => {
    const receipt = current.get(keys[index]);
    const label = labelOf(receipt);
    revisions.set(item.id, receipt?.id ?? null);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(item);
  });
  return {
    enabled,
    groups,
    revisions,
    labels: [...groups.keys()].filter(Boolean),
  };
}

export async function saveCollection(
  db: D1Database,
  actor: string,
  body: Record<string, unknown>,
) {
  const { productId, savedAt, revision, requestId } = body;
  if (
    Object.keys(body).some(
      (k) =>
        !['productId', 'savedAt', 'revision', 'label', 'requestId'].includes(k),
    ) ||
    typeof productId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(productId) ||
    typeof savedAt !== 'number' ||
    !Number.isSafeInteger(savedAt) ||
    (revision !== null &&
      (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) ||
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,100}$/.test(requestId) ||
    (body.label !== null && typeof body.label !== 'string')
  )
    throw new CollectionError('Choose one saved item and a collection.', 400);
  const label = body.label?.normalize('NFC').trim().replace(/ +/g, ' ') ?? '';
  if (
    body.label !== null &&
    (!/[\p{L}\p{N}]/u.test(label) ||
      label.length > 40 ||
      /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(label))
  )
    throw new CollectionError(
      'Use up to 40 letters, numbers and spaces for the name.',
      400,
    );
  await assertCurrentCustomerScope(db, actor);
  const item = await itemKey(actor, productId, savedAt);
  const key = 'collection-' + (await digestFormRequest([actor, requestId]));
  const id = await digestFormRequest([key, item, revision, label]);
  async function saved() {
    const seen = await db
      .prepare('SELECT id ' + own + ' AND request_id=?')
      .bind(actor, actor, key)
      .first<{ id: string }>();
    if (seen && seen.id !== id) throw new CollectionError(conflict);
    return Boolean(seen);
  }
  if (await saved()) return;
  const current = await db
    .prepare('SELECT ' + fields + ' ' + latest)
    .bind(actor, actor, item)
    .first<Receipt>();
  if ((current?.id ?? null) !== revision || labelOf(current) === label)
    throw new CollectionError(conflict);
  const guards = [
    ...offerGuard(
      db,
      `EXISTS(SELECT 1 FROM users WHERE id=? AND HEX(id)=HEX(?) AND HEX(status)=HEX('active') AND ${CURRENT_CUSTOMER_ROLE_SQL})`,
      [actor, actor],
    ),
    ...offerGuard(
      db,
      `EXISTS(SELECT 1 FROM wishlist_items w JOIN products ON products.id=w.product_id
      WHERE w.user_id=? AND HEX(w.user_id)=HEX(?) AND w.product_id=? AND HEX(w.product_id)=HEX(?)
        AND w.created_at=? AND ${publicProductVisibility()})`,
      [actor, actor, productId, productId, savedAt],
    ),
    ...offerGuard(db, `COALESCE((SELECT id ${latest}),'')=?`, [
      actor,
      actor,
      item,
      revision ?? '',
    ]),
  ];
  if (label) {
    const access = await readControl(db, 'buyerCollections');
    if (!access.enabled)
      throw new CollectionError(
        'Adding to collections is paused. You can still remove items.',
      );
    guards.push(...access.guards());
  }
  const now = Math.max(Date.now(), (current?.at ?? 0) + 1);
  // Like follows, these are private, already-read account receipts only.
  try {
    await db.batch([
      ...guards,
      db
        .prepare(`INSERT INTO notification_messages(
      id,recipient_user_id,audience_role,channel,template_key,subject_en,subject_ne,body_en,body_ne,
      related_type,related_id,status,request_id,created_at,sent_at,read_at)
      VALUES(?,?,'customer','in_app',?,?,?,?,?,'saved_collection',?,'read',?,?,?,?)`)
        .bind(
          id,
          actor,
          label ? 'collection.moved' : 'collection.removed',
          label
            ? 'Saved item moved to a collection'
            : 'Item removed from a collection',
          label ? 'सङ्ग्रहमा राखियो' : 'सङ्ग्रहबाट हटाइयो',
          label || 'This item is still in Saved items.',
          label || 'यो सामान अझै सुरक्षित सूचीमा छ।',
          item,
          key,
          now,
          now,
          now,
        ),
    ]);
  } catch (error) {
    await assertCurrentCustomerScope(db, actor);
    if (await saved()) return;
    if (/guard|constraint|duplicate/i.test(String(error)))
      throw new CollectionError(conflict);
    throw error;
  }
}
