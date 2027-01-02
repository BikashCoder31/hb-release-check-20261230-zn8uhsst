import { readControl, showControl } from '../control-centre/access';
import { offerGuard } from '../products/offer-support';
import type { OccasionRow } from '../db/repositories/products';
import { emptySeason, readSeasonChange, seasonGroupName, type Season } from './season-settings';

type SeasonRow = Season & { id: string };
const columns = 'occasion_id AS id, group_name AS groupName, group_sort_order AS groupOrder, season_starts_at AS starts, season_ends_at AS ends';
const discoveryColumns = ['occasion_id', 'group_name', 'group_sort_order', 'season_starts_at', 'season_ends_at'];

export async function hasDiscoveryStorage(db: D1Database) {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  const { results } = await db.prepare(maria
    ? `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='occasion_discovery'`
    : 'PRAGMA table_info(occasion_discovery)').all<{ name: string }>();
  const names = new Set(results.map(row => row.name));
  return discoveryColumns.every(column => names.has(column));
}

export type OccasionGroup = { name: string; entries: readonly OccasionRow[] };

// The shop and /occasions use the same live group order and half-open windows.
// Only the names and images already allowed for this surface go to the client.
export async function arrangeOccasions(db: D1Database, entries: readonly OccasionRow[], now: number) {
  const groups: OccasionGroup[] = [];
  const inSeason: OccasionRow[] = [];
  if (entries.length && await showControl(db, 'seasonalGifts') && await hasDiscoveryStorage(db)) {
    const { results } = await db.prepare(`
      SELECT o.id, d.group_name AS groupName,
        CASE WHEN d.season_starts_at <= ? AND d.season_ends_at > ? THEN 1 ELSE 0 END AS currentSeason
      FROM occasion_discovery d JOIN occasions o ON o.id=d.occasion_id
      WHERE o.is_active=1
      ORDER BY d.group_sort_order, d.group_name, o.sort_order, o.name_en, o.id
    `).bind(now, now).all<{ id: string; groupName: string | null; currentSeason: number }>();
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    const grouped = new Map<string, OccasionRow[]>();
    const assigned = new Set<string>();
    for (const row of results) {
      const entry = byId.get(row.id);
      if (!entry) continue;
      if (Number(row.currentSeason) === 1) inSeason.push(entry);
      // Old records store both names in one field. Group by the visible name only.
      const name = seasonGroupName(row.groupName);
      if (!name) continue;
      const group = grouped.get(name) ?? [];
      group.push(entry);
      grouped.set(name, group);
      assigned.add(entry.id);
    }
    for (const [name, groupEntries] of grouped) groups.push({ name, entries: groupEntries });
    const unassigned = entries.filter(entry => !assigned.has(entry.id));
    if (groups.length && unassigned.length) groups.push({ name: 'More occasions', entries: unassigned });
  }
  return { groups, inSeason };
}

export async function readSeasonSettings(db: D1Database) {
  if (!await hasDiscoveryStorage(db)) return null;
  const [enabled, seasons, history] = await Promise.all([
    showControl(db, 'seasonalGifts'),
    db.prepare('SELECT ' + columns + ' FROM occasion_discovery').all<SeasonRow>(),
    db.prepare(`SELECT a.created_at AS at, a.reason, u.display_name AS actor, a.next_json AS updated
      FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
      WHERE a.subject_type='occasion' AND a.action IN ('catalog.occasion.created','catalog.occasion.updated')
        AND instr(a.next_json,'"season":')>0 ORDER BY a.created_at DESC,a.id DESC LIMIT 10`)
      .all<{ at: number; reason: string; actor: string | null; updated: string }>(),
  ]);
  return { enabled, seasons: seasons.results, changes: history.results.map(({ updated, ...row }) => {
    const entry = JSON.parse(updated) as { nameEn: string; season: Season };
    return { ...row, name: entry.nameEn, season: entry.season };
  }) };
}

export type SeasonSettings = Awaited<ReturnType<typeof readSeasonSettings>>;

// Called only from the Super Admin catalogue save, under its form, actor,
// current occasion revision and audit receipt, all in the same transaction.
export async function prepareSeasonChange(db: D1Database, id: string, input: unknown) {
  const control = await readControl(db, 'seasonalGifts');
  if (!control.enabled) throw new RangeError('Gift seasons are paused. Refresh the catalogue before saving.');
  if (!await hasDiscoveryStorage(db)) throw new RangeError('Gift seasons are unavailable here.');
  const row = await db.prepare('SELECT ' + columns + ' FROM occasion_discovery WHERE occasion_id=?')
    .bind(id).first<SeasonRow>();
  const previous = row ? { groupName: row.groupName, groupOrder: row.groupOrder, starts: row.starts, ends: row.ends } : emptySeason;
  const { next, reason } = readSeasonChange(input, previous);
  const values = [next.groupName, next.groupOrder, next.starts, next.ends];
  const change = row
    ? db.prepare('UPDATE occasion_discovery SET group_name=?,group_sort_order=?,season_starts_at=?,season_ends_at=? WHERE occasion_id=?')
      .bind(...values, id)
    : db.prepare('INSERT INTO occasion_discovery (occasion_id,group_name,group_sort_order,season_starts_at,season_ends_at) VALUES (?,?,?,?,?)')
      .bind(id, ...values);
  return { previous, next, reason, change, guards: [
    ...control.guards(),
    ...offerGuard(db, `EXISTS(SELECT 1 FROM occasion_discovery WHERE occasion_id=? AND COALESCE(group_name,'')=?
      AND group_sort_order=? AND COALESCE(season_starts_at,-1)=? AND COALESCE(season_ends_at,-1)=?)`,
    [id, next.groupName ?? '', next.groupOrder, next.starts ?? -1, next.ends ?? -1]),
  ] };
}
