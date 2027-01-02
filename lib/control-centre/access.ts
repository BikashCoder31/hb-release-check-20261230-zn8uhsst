import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { offerGuard } from '../products/offer-support';
import {
  allowed,
  currentSetting,
  initialRule,
  prerequisites,
  parseRule,
  type Feature,
  type PackingList,
  type Setting,
} from './features';

export const storageKey = (key: Feature) => 'control:' + key;

export function unpack(key: Feature, raw: string | null): Setting {
  if (raw === null)
    return { revision: null, rule: initialRule(key), planned: null };
  const stored = JSON.parse(raw) as Setting;
  if (
    !stored ||
    typeof stored.revision !== 'string' ||
    !stored.revision ||
    (stored.planned !== null && !Number.isSafeInteger(stored.planned?.at))
  )
    throw new Error('Invalid control record.');
  return {
    revision: stored.revision,
    rule: parseRule(key, stored.rule),
    planned: stored.planned
      ? { at: stored.planned.at, rule: parseRule(key, stored.planned.rule) }
      : null,
  };
}

// Failure of an optional tool should not stop access to order history,
// an existing payment or the rest of a shop. Writes always use readControl.
export async function showControl(
  db: D1Database,
  key: Exclude<Feature, 'packing'>,
  sellerId?: string | null,
) {
  try {
    return (await readControl(db, key, sellerId)).enabled;
  } catch {
    return false;
  }
}

export async function readGiftGuide(db: D1Database) {
  try {
    const control = await readControl(db, 'gifts');
    return control.enabled ? control.setting.rule.gift : undefined;
  } catch {
    return undefined;
  }
}

// One fresh read per Shop render. Return display values only, never a
// permission for a write. Suggestions only need the three filter controls.
export async function readShopDisplay(db: D1Database, includeTools: boolean, now = Date.now()) {
  const features: Feature[] = ['sizeFilters', 'brandFilters', 'discoveryFilters'];
  if (includeTools) features.push('gifts', 'productCompare', 'orders', 'recipientIdeas');
  const keys = [...new Set(features.flatMap(key => [key, ...prerequisites(key)]))];
  const active = new Map<Feature, Setting['rule']>();
  try {
    const { results, success } = await db.prepare(
      'SELECT `key` AS name,value FROM marketplace_settings WHERE `key` IN (' +
        keys.map(() => '?').join(',') + ')',
    ).bind(...keys.map(storageKey)).all<{ name: string; value: string }>();
    if (!success) throw new Error('Shop settings unavailable.');
    const values = new Map(results.map(row => [row.name, row.value]));
    for (const key of keys) {
      try {
        const { rule } = currentSetting(unpack(key, values.get(storageKey(key)) ?? null), now);
        if (allowed(rule)) active.set(key, rule);
      } catch {
        // One damaged optional setting must not hide unrelated tools.
      }
    }
  } catch {
    active.clear();
  }
  const visible = (key: Feature) =>
    prerequisites(key).every(parent => active.has(parent)) ? active.get(key) : undefined;
  return {
    sizeFilters: !!visible('sizeFilters'),
    brandFilters: !!visible('brandFilters'),
    filterDisplay: visible('discoveryFilters')?.filterDisplay,
    giftGuide: visible('gifts')?.gift,
    compare: !!visible('productCompare'),
    ordersOpen: !!visible('orders'),
    ideas: visible('recipientIdeas')?.recipientIdeas ?? [],
  };
}

// Recheck the exact policy AND its effective interval inside the business transaction.
// A request started before a switch or scheduled cutover cannot use stale permission.
export async function readControl(
  db: D1Database,
  key: Feature,
  sellerId?: string | null,
  now = Date.now(),
) {
  const [control, ...parents] = await Promise.all(
    [key, ...prerequisites(key)].map((item) =>
      readSingleControl(db, item, sellerId, now),
    ),
  );
  if (!parents.length) return control;
  return {
    ...control,
    enabled: control.enabled && parents.every((item) => item.enabled),
    guards: () => [
      ...parents.flatMap((item) => item.guards()),
      ...control.guards(),
    ],
  };
}

async function readSingleControl(
  db: D1Database,
  key: Feature,
  sellerId: string | null | undefined,
  now: number,
) {
  const name = storageKey(key);
  const row = await db
    .prepare('SELECT value FROM marketplace_settings WHERE `key`=?')
    .bind(name)
    .first<{ value: string }>();
  const saved = unpack(key, row?.value ?? null);
  const setting = currentSetting(saved, now);
  const enabled = allowed(setting.rule, sellerId);
  const checklist: PackingList | undefined =
    key === 'packing' && enabled && setting.revision
      ? { revision: setting.revision, checks: setting.rule.checks }
      : undefined;
  function guards() {
    let sql = row
      ? 'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))'
      : 'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)';
    const params: unknown[] = row ? [name, row.value] : [name];
    if (saved.planned) {
      sql +=
        ' AND ' +
        checkoutCommitClock(db) +
        (setting.planned ? ' < ?' : ' >= ?');
      params.push(saved.planned.at);
    }
    return offerGuard(db, sql, params);
  }
  return { enabled, setting, checklist, guards, raw: row?.value ?? null };
}

export function matchesPackingList(
  expected: PackingList | undefined,
  submitted: unknown,
) {
  if (!expected) return submitted === undefined;
  if (!submitted || typeof submitted !== 'object') return false;
  const { revision, checks, optional } = submitted as PackingList;
  if (
    Object.keys(submitted).some(
      (k) => !['revision', 'checks', 'optional'].includes(k),
    )
  )
    return false;
  if (
    optional !== undefined &&
    (!Array.isArray(optional) ||
      !expected.optional ||
      new Set(optional).size !== optional.length ||
      optional.some((step) => !expected.optional?.includes(step)))
  )
    return false;
  return (
    revision === expected.revision &&
    Array.isArray(checks) &&
    checks.length === expected.checks.length &&
    checks.every((line, i) => line === expected.checks[i])
  );
}
