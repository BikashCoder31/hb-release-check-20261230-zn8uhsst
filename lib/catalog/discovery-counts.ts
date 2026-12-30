import { validMaterial } from '../products/checked-facts';

// Only the labels copied by a staff review on the current publication can be
// matched. Never search the evidence text or infer a material from prose.
export function checkedMaterialsSql(db: D1Database) {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  const list = maria
    ? "JSON_TABLE(d.review_json,'$.checkedMaterials[*]' COLUMNS(label VARCHAR(80) PATH '$')) checked"
    : "json_each(d.review_json,'$.checkedMaterials') checked";
  const text = "json_extract(d.review_json,'$.checkedMaterialText')";
  return `checked_materials AS (
    SELECT h.product_id, ${maria ? 'checked.label' : 'checked.value'} AS material
    FROM product_publication_heads h
    INNER JOIN product_publication_decisions d ON d.id=h.current_publication_id AND d.version_id=h.current_version_id
    INNER JOIN products listed ON listed.id=h.product_id
    CROSS JOIN ${list}
    WHERE d.action IN ('approve_and_publish','publish_approved')
      AND ${maria ? 'BINARY JSON_UNQUOTE(' + text + ')' : text}=listed.materials
  )`;
}

export const verifiedOriginSql = `(products.origin_evidence_status='verified'
  AND LENGTH(TRIM(products.origin_evidence_reference))>0
  AND LOWER(TRIM(products.country_of_origin)) NOT IN ('','unknown','not stated','not provided','requires seller input','not stated on the source page','n/a','none'))`;

export type DiscoveryCounts = {
  categories: Record<string, number>;
  occasions: Record<string, number>;
  materials: { label: string; total: number }[];
  ready: number;
  verifiedOrigin: number;
};

// For each choice, count products matching the other groups. A multi-tagged
// item counts once per choice. Fixed campaign restrictions stay in the base.
export async function discoveryCounts(
  db: D1Database,
  query: {
    withClause: string;
    source: string;
    bindings: (string | number)[];
    search: { cteBindings: string[] };
    flags: string;
    applied: string;
  },
): Promise<DiscoveryCounts> {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  const rows = await db
    .prepare(`${query.withClause}, filter_products AS (
    SELECT products.id, categories.slug AS category_slug, ${query.flags}
    ${query.source}
  ), filter_matches AS (
    SELECT filter_products.*, ${query.applied} FROM filter_products
  )
  SELECT 'category' AS kind, m.category_slug AS label, COUNT(DISTINCT m.id) AS total
    FROM filter_matches m
    WHERE occasion_ok AND material_ok AND origin_ok AND ready_ok GROUP BY m.category_slug
  UNION ALL
  SELECT 'occasion',o.slug,COUNT(DISTINCT m.id) FROM filter_matches m
    INNER JOIN product_occasions po ON po.product_id=m.id
    INNER JOIN occasions o ON o.id=po.occasion_id AND o.is_active=1
    WHERE category_ok AND material_ok AND origin_ok AND ready_ok GROUP BY o.slug
  UNION ALL
  SELECT 'material', c.material,COUNT(DISTINCT m.id) FROM filter_matches m
    INNER JOIN checked_materials c ON c.product_id=m.id
    WHERE category_ok AND occasion_ok AND origin_ok AND ready_ok
    GROUP BY ${maria ? 'BINARY c.material,' : ''}c.material
  UNION ALL
  SELECT 'origin','',COUNT(DISTINCT m.id) FROM filter_matches m
    WHERE category_ok AND occasion_ok AND material_ok AND verified_origin AND ready_ok
  UNION ALL
  SELECT 'ready','',COUNT(DISTINCT m.id) FROM filter_matches m
    WHERE category_ok AND occasion_ok AND material_ok AND origin_ok AND ready_now`)
    .bind(...query.search.cteBindings, ...query.bindings)
    .all<{ kind: string; label: string; total: number }>();
  const result: DiscoveryCounts = {
    categories: Object.create(null),
    occasions: Object.create(null),
    materials: [],
    ready: 0,
    verifiedOrigin: 0,
  };
  for (const { kind, label, total } of rows.results) {
    if (kind === 'category') result.categories[label] = Number(total);
    if (kind === 'occasion') result.occasions[label] = Number(total);
    if (kind === 'material' && validMaterial(label))
      result.materials.push({ label, total: Number(total) });
    if (kind === 'origin') result.verifiedOrigin = Number(total);
    if (kind === 'ready') result.ready = Number(total);
  }
  result.materials.sort((a, b) => a.label.localeCompare(b.label));
  return result;
}
