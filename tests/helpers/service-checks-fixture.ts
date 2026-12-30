import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { localPreviewBindings } from '../../lib/staging/local-preview-bindings';
import { requireDatabase } from '../../lib/db/d1';
import type { ServiceBindings } from '../../lib/control-centre/service-checks';

export const origin = 'http://localhost:3018';
export const path = '/admin/control-centre/service-checks';
const local = localPreviewBindings(
  {
    NODE_ENV: 'development',
    HASTABAZAAR_RUNTIME_ENV: 'local_staging',
    APP_ORIGIN: origin,
    HASTABAZAAR_MAIL_MODE: 'capture',
    HASTABAZAAR_PAYMENT_MODE: 'simulated',
    HASTABAZAAR_RECIPIENT_DOMAIN: 'local.hastabazaar.test',
  },
  'serve',
);
type MutableFixture = {
  -readonly [K in keyof ServiceBindings]: ServiceBindings[K];
};
const runtime: { bindings: MutableFixture; subject: string | null } = {
  bindings: { ...local },
  subject: null,
};
Object.assign(globalThis, { serviceFixture: runtime });
registerHooks({
  resolve(id, ctx, next) {
    const stubs: Record<string, string> = {
      'cloudflare:workers':
        'export const env=globalThis.serviceFixture.bindings',
      'next/navigation': 'export function redirect(path){throw Error(path)}',
      '@/app/auth': `export async function getAuthenticatedUser(){const userId=globalThis.serviceFixture.subject;
    return userId?{userId,email:'fixture@local.hastabazaar.test',mailboxVerified:true}:null}
    export const requireAuthenticatedUser=getAuthenticatedUser`,
    };
    return stubs[id]
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(stubs[id]),
          shortCircuit: true,
        }
      : next(id, ctx);
  },
});

export async function serviceFixture() {
  const { publicCheckoutFixture } = await import('./public-checkout-fixture');
  const f = await publicCheckoutFixture({ bank: true });
  try {
    assert.ok(
      f.sqlite
        .prepare('PRAGMA database_list')
        .all()
        .every((row) => row.file === ''),
    );
    if (
      !f.sqlite
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fonepay_checkout_intents'",
        )
        .get()
    ) {
      const qr = readFileSync(
        new URL('../../drizzle/0173_fonepay_checkout.sql', import.meta.url),
        'utf8',
      );
      f.sqlite.exec(qr);
    }
    const actor = f.sqlite
      .prepare(
        "SELECT u.id,u.auth_subject AS subject FROM users u JOIN user_roles r ON r.user_id=u.id WHERE r.role='super_admin' AND u.status='active' LIMIT 1",
      )
      .get();
    assert.ok(actor?.id && actor.subject);
    Object.assign(runtime.bindings, local, { DB: f.db });
    runtime.subject = String(actor.subject);
    const db = requireDatabase(runtime.bindings);
    const { serviceOverview } =
      await import('../../lib/control-centre/service-checks');
    const { POST } =
      await import('../../app/api/admin/control-centre/service-checks/route');
    return {
      ...f,
      db,
      actor: String(actor.id),
      runtime,
      POST,
      read: () => serviceOverview(db, runtime.bindings, String(actor.id)),
    };
  } catch (error) {
    f.dispose();
    throw error;
  }
}
