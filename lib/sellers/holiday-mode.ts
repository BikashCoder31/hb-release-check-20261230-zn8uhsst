import { createHash } from 'node:crypto';
import { readControl, showControl } from '../control-centre/access';
import { offerGuard } from '../products/offer-support';

export const holidayMessage = 'This shop is taking a break. You can save items and order later.';
const prefix = 'holiday:';
const keyFor = (id: string) => prefix + createHash('sha256').update(id).digest('hex');
const refresh = 'Your shop or its settings changed. Refresh the page and check again.';

export class HolidayError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 409) { super(message); }
}

export type HolidayState = { revision: string | null; paused: boolean; changedAt: number | null };

// One indexed prefix scan, independent of page size. The seller ID is stored
// alongside the decision so discovery can filter before ranking or counting.
export function holidaySellersSql(db: D1Database) {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  const field = (name: string) => {
    const value = `json_extract(value,'$.${name}')`;
    return maria ? `JSON_UNQUOTE(${value})` : value;
  };
  return `SELECT ${field('sellerId')} AS id FROM marketplace_settings
    WHERE \`key\` ${maria ? 'LIKE' : 'GLOB'} '${prefix}${maria ? '%' : '*'}'
      AND ${field('paused')}=${maria ? "'true'" : '1'} AND ${field('sellerId')} IS NOT NULL`;
}
function parseHoliday(id: string, value?: string): HolidayState {
  if (value === undefined) return { revision: null, paused: false, changedAt: null };
  const state = JSON.parse(value) as HolidayState & { sellerId: string };
  if (!state || state.sellerId !== id || typeof state.paused !== 'boolean' || typeof state.revision !== 'string' ||
      !state.revision || !Number.isSafeInteger(state.changedAt)) throw new Error('Cannot check shop availability.');
  return { revision: state.revision, paused: state.paused, changedAt: state.changedAt };
}

// Only the seller can end a break. Revoking permission for new breaks never
// silently opens a shop, even when a scheduled Control Centre change takes effect.
export async function readShopHolidays(db: D1Database, sellerIds: string[]) {
  const keys = new Map([...new Set(sellerIds)].map(id => [id, keyFor(id)]));
  const rows = keys.size ? (await db.prepare('SELECT `key` AS name,value FROM marketplace_settings WHERE `key` IN (' +
    [...keys].map(() => '?').join(',') + ')').bind(...keys.values()).all<{name:string; value:string}>()).results : [];
  const records = new Map(rows.map(row => [row.name, row.value]));
  const states = new Map([...keys].map(([id, name]) => [id, parseHoliday(id, records.get(name))]));
  function guards() {
    if (!keys.size) return [];
    const params: string[] = [];
    const tests = [...keys.values()].map(name => {
      const raw = records.get(name);
      params.push(name);
      if (raw === undefined) return 'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)';
      params.push(raw);
      return 'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))';
    });
    return offerGuard(db, tests.join(' AND '), params);
  }
  return { states, guards, paused: [...states.values()].some(state => state.paused) };
}

type Owner = { sellerId: string; userId: string; authSubject: string };
// Active managed makers can own a shop without a registered seller role.
const ownerSql = `SELECT 1 FROM seller_profiles s JOIN users u ON u.id=s.user_id
  WHERE s.id=? AND u.id=? AND u.auth_subject=? AND u.status='active' AND (
    (s.status='approved' AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role='seller'))
    OR (s.status='under_review' AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role IN ('seller','customer'))
      AND EXISTS(SELECT 1 FROM seller_participation_profiles p WHERE p.seller_id=s.id
        AND p.participation_route='managed_maker' AND p.application_stage='active'))
  )`;
const ownerParams = (actor: Owner) => [actor.sellerId, actor.userId, actor.authSubject];

export async function holidayEditor(db: D1Database, actor: Owner) {
  if (!await db.prepare(ownerSql).bind(...ownerParams(actor)).first()) return null;
  const [status, canPause] = await Promise.all([
    readShopHolidays(db, [actor.sellerId]), showControl(db, 'holidayMode', actor.sellerId),
  ]);
  return { state: status.states.get(actor.sellerId)!, canPause };
}

export async function saveShopHoliday(db: D1Database, actor: Owner, body: Record<string, unknown>, now = Date.now()) {
  const { sellerId, revision, paused } = body;
  if (Object.keys(body).some(k => !['sellerId', 'revision', 'paused'].includes(k)) ||
      typeof paused !== 'boolean' || (revision !== null && typeof revision !== 'string'))
    throw new HolidayError('Check your choice and try again.', 400);
  if (sellerId !== actor.sellerId || !await db.prepare(ownerSql).bind(...ownerParams(actor)).first())
    throw new HolidayError('Only the shop owner can change Holiday Mode.', 403);
  const prior = await readShopHolidays(db, [sellerId]);
  const before = prior.states.get(sellerId)!;
  // A lost response can safely be retried. Never toggle or duplicate history.
  if (before.paused === paused) return before;
  if (before.revision !== revision) throw new HolidayError(refresh, 409);
  const control = paused ? await readControl(db, 'holidayMode', sellerId, now) : null;
  if (control && !control.enabled)
    throw new HolidayError('The marketplace has turned off new breaks for this shop.', 403);
  const next = { revision: crypto.randomUUID(), paused, changedAt: now };
  const key = keyFor(sellerId), raw = JSON.stringify({ ...next, sellerId });
  const write = before.revision === null
    ? db.prepare('INSERT INTO marketplace_settings (value,updated_by,updated_at,`key`) VALUES (?,?,?,?)')
    : db.prepare('UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=?');
  try {
    await db.batch([
      // Take the same per-shop write lock as checkout before checking authority and state.
      db.prepare('UPDATE seller_profiles SET updated_at=updated_at WHERE id=?').bind(sellerId),
      ...offerGuard(db, 'EXISTS(' + ownerSql + ')', ownerParams(actor)),
      ...prior.guards(),
      write.bind(raw, actor.userId, now, key),
      db.prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,reason,previous_json,next_json,created_at)
        VALUES (?,?,'seller.holiday.changed','seller',?,?,?,?,?)`)
        .bind(next.revision, actor.userId, sellerId, paused ? 'Owner started a break' : 'Owner ended a break',
          JSON.stringify(before), JSON.stringify(next), now),
      ...(control?.guards() ?? []),
    ]);
  } catch (error) {
    if (/guard|constraint|duplicate entry/i.test(String(error))) throw new HolidayError(refresh, 409);
    throw error;
  }
  return next;
}
