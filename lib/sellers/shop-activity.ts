import { minimumDiscoverySessions } from '../catalog/discovery-report';
import { readControl } from '../control-centre/access';
import { trafficScope } from '../db/repositories/analytics';
import { getEffectiveBusinessSetting } from '../db/repositories/business-settings';
import { publicProductVisibility } from '../products/eligibility';

type Count = { views: number; sessions: number };
type Owner = { sellerId: string; userId: string };

// This is a read of the existing first-party event stream. No new beacons,
// customer IDs, search terms, or private lists are sent to a shop.
export async function shopActivity(
  db: D1Database,
  owner: Owner,
  now = Date.now(),
) {
  const { sellerId, userId } = owner;
  const eligible = await db
    .prepare(`SELECT s.id AS shop,u.id AS actor FROM seller_profiles s
    JOIN users u ON s.user_id=u.id JOIN user_roles r ON r.user_id=u.id
    WHERE s.id=? AND u.id=? AND u.status='active' AND s.status='approved' AND r.role='seller'
      AND NOT EXISTS(SELECT 1 FROM seller_restrictions sr WHERE sr.seller_id=s.id AND
      (sr.mode='disabled' OR (sr.mode='suspended' AND sr.suspended_until>?)))`)
    .bind(sellerId, userId, now)
    .first<{ shop: string; actor: string }>();
  if (
    eligible?.shop !== sellerId ||
    eligible.actor !== userId ||
    !(await readControl(db, 'shopAnalytics', sellerId, now)).enabled
  )
    return null;
  const { value: policy } = await getEffectiveBusinessSetting(
    db,
    'first_party_analytics_policy',
    now,
  );
  if (!policy.enabled) return null;
  const days = Math.min(30, policy.retentionDays);
  const { predicate, bindings } = trafficScope(
    policy,
    now,
    now - days * 86_400_000,
  );
  const path =
    (db as D1Database & { dialect?: string }).dialect === 'mariadb'
      ? "CONCAT('/products/',products.slug)"
      : "'/products/' || products.slug";
  const minimum = minimumDiscoverySessions;
  const [shop, products] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS views,COUNT(DISTINCT session_id) AS sessions
      FROM traffic_events WHERE ${predicate} AND event_type='page_view'
      AND entity_key IS NULL AND HEX(path)=HEX(?) HAVING COUNT(DISTINCT session_id)>=?`)
      .bind(...bindings, '/makers/' + sellerId, minimum)
      .first<Count>(),
    db
      .prepare(`WITH views_in_range AS (
      SELECT session_id,entity_key,path FROM traffic_events WHERE ${predicate} AND event_type='product_view'
    ) SELECT COUNT(*) AS views,COUNT(DISTINCT v.session_id) AS sessions
      FROM views_in_range v JOIN products ON products.slug=v.entity_key AND HEX(v.path)=HEX(${path})
      JOIN categories c ON c.id=products.category_id AND c.is_active=1
      WHERE products.seller_id=? AND ${publicProductVisibility('products', now)}
      HAVING COUNT(DISTINCT v.session_id)>=?`)
      .bind(...bindings, sellerId, minimum)
      .first<Count>(),
  ]);
  return { days, minimum, shop, products };
}
