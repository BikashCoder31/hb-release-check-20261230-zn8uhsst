import { registerHooks } from 'node:module';
import type { TestContext } from 'node:test';
import { saveFormDraft, publishFormDraft } from '../../lib/db/repositories/form-catalog';
import { publishedOfferFixture } from './public-offer-fixture';

const runtime = globalThis as typeof globalThis & {
  giftSeasonDb: D1Database;
  giftStaff: { id: string; role: string };
};
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return {
    url: 'data:text/javascript,export const env={get DB(){return globalThis.giftSeasonDb}}', shortCircuit: true,
  };
  if (specifier === '@/lib/auth/staff') return {
    url: 'data:text/javascript,export class StaffAuthorizationError extends Error{}; export async function requireStaffApi(){return globalThis.giftStaff}',
    shortCircuit: true,
  };
  return next(specifier, context);
} });

export async function giftSeasonFixture(t: TestContext) {
  const f = await publishedOfferFixture();
  t.after(() => f.dispose());
  runtime.giftSeasonDb = f.db;
  runtime.giftStaff = { id: 'reviewer', role: 'super_admin' };
  const formId = 'staff.catalog';
  const current = f.sqlite.prepare("SELECT MAX(version) n FROM form_config_versions WHERE form_id=? AND status='published'").get(formId);
  const setup = { formId, actorId: 'reviewer', actorRole: 'super_admin' as const, expectedPublishedVersion: Number(current?.n ?? 0),
    reason: 'Verify season changes with a real catalogue form in this fixture.', now: Date.now() };
  const draft = await saveFormDraft(f.db, { ...setup, config: { formId, fields: [] }, requestId: 'season-form-draft' });
  const form = await publishFormDraft(f.db, { ...setup, draftId: draft.id, expectedDraftRevision: draft.revision, requestId: 'season-form-publish' });
  f.sqlite.exec(`CREATE TABLE occasion_discovery (
    occasion_id TEXT PRIMARY KEY REFERENCES occasions(id), group_name TEXT, group_sort_order INTEGER NOT NULL DEFAULT 0,
    season_starts_at INTEGER, season_ends_at INTEGER
  );
  INSERT INTO occasions(id,slug,name_en,is_active,sort_order,created_at,updated_at) VALUES
    ('fest','test-festival','Test Festival',1,0,1,1),('hidden-season','secret-holiday','Private holiday',0,1,1,1);
  INSERT INTO occasion_discovery VALUES ('hidden-season','Hidden group',0,1,3000000000000);`);
  f.sqlite.prepare('INSERT INTO product_occasions(product_id,occasion_id,created_at) VALUES (?,?,?)').run(f.productId, 'fest', 1);
  const body = { id: 'fest', kind: 'occasion', slug: 'test-festival', nameEn: 'Seasonal Festival', nameNe: 'चाडपर्व',
    sortOrder: 1, isActive: true, expectedUpdatedAt: 1, formVersion: form.version, customAnswers: [],
    idempotencyKey: crypto.randomUUID(), season: { english: 'Festivals', nepali: 'पर्व', order: '1',
      from: '2026-09-01T09:00', until: '2026-10-01T09:00', reason: 'Show the festival near the holiday.' } };
  const { POST } = await import('../../app/api/admin/catalog/route');
  const origin = 'https://gift-seasons.test';
  const post = (input: unknown, intended = 'reviewer') => POST(new Request(origin + '/api/admin/catalog', {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'X-Hastabazaar-Actor': intended },
    body: JSON.stringify(input),
  }));
  return { ...f, runtime, body, POST, post, origin };
}
