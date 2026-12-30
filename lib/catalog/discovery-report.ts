import { showControl } from '../control-centre/access';
import { trafficScope } from '../db/repositories/analytics';
import { getEffectiveBusinessSetting } from '../db/repositories/business-settings';
import { staffReadGuard } from '../db/repositories/staff-mutation-guard';
import { publicProductVisibility } from '../products/eligibility';

export const minimumDiscoverySessions = 5;
type Counts = { views: number; sessions: number };

// Existing first-party events only. No query strings, visitor IDs or gift
// answers are returned. Product views describe current tags, not search intent.
export async function readDiscoveryReport(db: D1Database, actorId: string, now = Date.now()) {
  await staffReadGuard(db, actorId, ['catalog.manage'], Error, 'super_admin');
  if (!await showControl(db, 'discoveryReports')) return null;
  const { value: policy } = await getEffectiveBusinessSetting(db, 'first_party_analytics_policy', now);
  if (!policy.enabled) return { state: 'paused' as const };
  const days = Math.min(30, policy.retentionDays);
  const { predicate, bindings } = trafficScope(policy, now, now - days * 86_400_000);
  const productPath = (db as D1Database & { dialect?: string }).dialect === 'mariadb'
    ? "CONCAT('/products/',products.slug)" : "'/products/' || products.slug";
  const [directories, occasions] = await Promise.all([
    db.prepare(`SELECT path, COUNT(*) AS views, COUNT(DISTINCT session_id) AS sessions
      FROM traffic_events WHERE ${predicate} AND event_type='page_view' AND entity_key IS NULL
        AND path IN ('/shop','/occasions','/categories')
      GROUP BY path HAVING COUNT(DISTINCT session_id)>=? ORDER BY views DESC,path`)
      .bind(...bindings, minimumDiscoverySessions).all<Counts & { path: string }>(),
    db.prepare(`WITH views_in_range AS (
        SELECT session_id,entity_key,path FROM traffic_events WHERE ${predicate} AND event_type='product_view'
      )
      SELECT o.name_en AS nameEn, o.name_ne AS nameNe, COUNT(*) AS views, COUNT(DISTINCT v.session_id) AS sessions
      FROM views_in_range v JOIN products ON products.slug=v.entity_key AND v.path=${productPath}
      JOIN categories c ON c.id=products.category_id AND c.is_active=1
      JOIN product_occasions po ON po.product_id=products.id
      JOIN occasions o ON o.id=po.occasion_id AND o.is_active=1
      WHERE products.status='published' AND ${publicProductVisibility('products', now)}
      GROUP BY o.id,o.name_en,o.name_ne HAVING COUNT(DISTINCT v.session_id)>=?
      ORDER BY views DESC,o.name_en,o.id LIMIT 10`)
      .bind(...bindings, minimumDiscoverySessions).all<Counts & { nameEn: string; nameNe: string | null }>(),
  ]);
  return { state: 'active' as const, days, minimum: minimumDiscoverySessions,
    directories: directories.results, occasions: occasions.results };
}

export type DiscoveryReport = Awaited<ReturnType<typeof readDiscoveryReport>>;
