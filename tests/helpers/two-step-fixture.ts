import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { securityDatabase } from './security-database';
import {
  createHostedSessionForUser,
  getHostedIdentity,
  passwordRecord,
} from '../../lib/auth/hosted-session';
import { SecurityStore } from '../../lib/security/store';
import { readControl } from '../../lib/control-centre/access';
import { saveControl } from '../../lib/control-centre/management';

export const origin = 'https://two-step.example.test';
const key = Buffer.alloc(32, 61).toString('base64url');
const bindings = {
  DB: null as D1Database | null,
  HASTABAZAAR_SECURITY_KEY: key,
  HASTABAZAAR_RUNTIME_ENV: 'test',
  APP_ORIGIN: origin,
  SECURITY_POLICY: {
    async read() {
      return true;
    },
    async mark() {},
  },
  EMAIL: {
    configured: true,
    async send(message: { to: string; text: string }) {
      notices.push(message);
    },
  },
};
const notices: { to: string; text: string }[] = [];
const scope = { bindings, headers: new Headers() };
Object.assign(globalThis, { twoStepFixture: scope });
registerHooks({
  resolve(specifier, context, next) {
    const modules: Record<string, string> = {
      'cloudflare:workers':
        'export const env=globalThis.twoStepFixture.bindings',
      'next/headers':
        'export async function headers(){return globalThis.twoStepFixture.headers}',
      'next/navigation':
        'export function redirect(url){throw Error("redirect:"+url)}',
    };
    return modules[specifier]
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]),
          shortCircuit: true,
        }
      : next(specifier, context);
  },
});

export async function twoStepFixture(
  role: 'customer' | 'seller' | 'admin' | 'super_admin',
  { pauseBeforeEnrollment = false } = {},
) {
  const f = securityDatabase({ accountHistory: true });
  const { db, sqlite } = f;
  bindings.DB = db;
  notices.length = 0;
  const email = 'person@local.hastabazaar.test';
  const password = 'Fictional app sign-in 1234';
  sqlite.exec(`CREATE TABLE staff_permission_profiles(user_id TEXT PRIMARY KEY,permissions_json TEXT);
    CREATE TABLE staff_permission_guards(id TEXT PRIMARY KEY,valid INTEGER CHECK(valid=1));
    CREATE TABLE orders(id TEXT PRIMARY KEY,status TEXT);
    CREATE TABLE product_reviews(id TEXT PRIMARY KEY);
    CREATE TABLE seller_profiles(id TEXT PRIMARY KEY,trading_name TEXT);
    CREATE TABLE order_items(order_id TEXT,seller_id TEXT,fulfillment_status TEXT);
    INSERT INTO users VALUES ('owner','owner','owner@local.hastabazaar.test','Owner','active',0),
      ('person','login','person@local.hastabazaar.test','Person','active',0);
    INSERT INTO user_roles VALUES ('owner','super_admin');
    INSERT INTO account_email_verifications VALUES ('person','person@local.hastabazaar.test',1);`);
  // The owner can pause optional setup before the new Super Admin joins.
  // With both present, the same request would still be waiting for review.
  if (pauseBeforeEnrollment) {
    await setControl('paused');
    assert.equal((await readControl(db, 'twoStepSetup')).enabled, false);
  }
  sqlite.prepare('INSERT INTO user_roles VALUES (?,?)').run('person', role);
  sqlite.exec(readFileSync('drizzle/0056_form_catalog.sql', 'utf8'));
  sqlite.exec(`ALTER TABLE form_answer_sets ADD COLUMN health_environment TEXT;
    ALTER TABLE form_answer_sets ADD COLUMN health_release_id TEXT;
    INSERT INTO form_config_versions VALUES ('password-v1','identity.login-password',1,1,'published',
      '{"formId":"identity.login-password","fields":[]}','test','owner',1,'owner',1,'owner',1,'initial');`);
  const credential = await passwordRecord(password);
  sqlite
    .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
    .run('person', credential.hash, credential.salt, 1, 1);
  const store = new SecurityStore(db, key);
  await store.initialize(
    role === 'seller' || role === 'customer' ? ['owner'] : ['owner', 'person'],
  );
  const token = await createHostedSessionForUser(db, 'person', Date.now(), {
    securityKey: key,
    initialized: true,
    passwordHash: credential.hash,
  });
  let cookie = 'hastabazaar_session=' + token;
  scope.headers = new Headers({ cookie });

  async function setControl(
    mode: 'on' | 'paused',
    starts: number | null = null,
    actor = 'owner',
  ) {
    const { setting } = await readControl(db, 'twoStepSetup');
    await saveControl(db, actor, {
      key: 'twoStepSetup',
      revision: setting.revision,
      reason: 'Check sign-in setup',
      starts,
      currentStart: setting.planned?.at ?? null,
      rule: { mode, shops: [], checks: [] },
    });
  }
  const routes = {
    status: (await import('../../app/api/security/status/route')).GET,
    setup: (await import('../../app/api/security/setup/route')).POST,
    confirm: (await import('../../app/api/security/confirm/route')).POST,
    disable: (await import('../../app/api/security/disable/route')).POST,
    verify: (await import('../../app/api/security/verify/route')).POST,
    recovery: (await import('../../app/api/security/recovery/route')).POST,
    bootstrap: (await import('../../app/api/security/bootstrap/route')).POST,
  };
  const login = (await import('../../app/api/auth/login/route')).POST;
  function accept(value: string) {
    cookie = value;
    scope.headers = new Headers({ cookie });
  }
  async function call(
    action: keyof typeof routes,
    data?: object,
    expected = 200,
  ) {
    const result = await routes[action](
      new Request(origin + '/api/security/' + action, {
        method: data ? 'POST' : 'GET',
        headers: {
          origin,
          cookie,
          'content-type': 'application/json',
          'x-hastabazaar-actor': 'person',
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      }),
    );
    const body = (await result.json()) as Record<string, unknown>;
    assert.equal(
      result.status,
      expected,
      action + ' ' + (typeof body.error === 'string' ? body.error : ''),
    );
    const next = result.headers.get('set-cookie');
    if (next) accept(next.split(';')[0]);
    return body;
  }
  async function signIn() {
    const form = new FormData();
    for (const [name, value] of Object.entries({
      requestId: crypto.randomUUID(),
      formVersion: '1',
      email,
      password,
      return_to: '/shop',
    }))
      form.set(name, value);
    const result = await login(
      new Request(origin + '/api/auth/login', {
        method: 'POST',
        headers: { origin },
        body: form,
      }),
    );
    assert.equal(result.status, 303, await result.text());
    accept(result.headers.get('set-cookie')!.split(';')[0]);
    return result.headers.get('location');
  }
  const identity = () =>
    getHostedIdentity(db, scope.headers, Date.now(), {
      securityKey: key,
      initialized: true,
      readOnly: true,
    });
  return {
    ...f,
    routes,
    identity,
    store,
    token,
    notices,
    email,
    password,
    call,
    signIn,
    accept,
    setControl,
  };
}
