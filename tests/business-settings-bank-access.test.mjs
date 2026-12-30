import fs from 'node:fs';
import { compileFunction } from 'node:vm';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
const root = process.cwd();
const fromRoot = createRequire(join(root, 'package.json'));
const ts = fromRoot('typescript');
const React = fromRoot('react');
const { renderToStaticMarkup } = fromRoot('react-dom/server');
function load(path, stubs = {}) {
  const code = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  assert.equal(code.diagnostics.length, 0);
  const out = {};
  compileFunction(code.outputText, ['exports', 'require'], { filename: path })(
    out,
    (id) => {
      if (id === 'react' || id === 'react/jsx-runtime') return fromRoot(id);
      if (id in stubs) return stubs[id];
      throw Error('Unexpected dependency: ' + id);
    },
  );
  return out;
}
const permissions = load('lib/marketplace/permissions.ts');
const guard = load('lib/db/repositories/staff-mutation-guard.ts', {
  '../../marketplace/permissions': permissions,
});
const { getCompanyAccountWorkspace } = load(
  'lib/payments/company-accounts.ts',
  {
    './manual-payment-deadline': {},
    './issued-bank-account': {},
    '../content/company-details': {},
    '../db/repositories/staff-mutation-guard': guard,
    '../db/repositories/platform-service-fee': {},
    '../workflows/contracts': {},
    '../workflows/service-clock': {},
    '../operations/business-notifications': {},
  },
);
const bank = load('components/admin/company-bank-accounts.tsx', {
  'next/navigation': { useRouter: () => ({ refresh() {} }) },
});
function fixture(t, role = 'super_admin') {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(`
  CREATE TABLE users(id,display_name,status);
  CREATE TABLE user_roles(user_id,role);
  CREATE TABLE staff_permission_profiles(user_id,permissions_json);
  CREATE TABLE staff_permission_guards(id,valid CHECK(valid=1));
  CREATE TABLE company_payment_accounts(id,revision,latest_version_id,created_at);
  CREATE TABLE company_payment_account_versions(id,account_id,number,revision,status,details_json,evidence_reference,conflicts_json,created_by,created_at,verified_by,verified_at,verification_reference);
  CREATE TABLE company_payment_account_current(version_id,revision,currency);
  CREATE TABLE company_payment_account_events(account_id,version_id,actor_id,action,reason,created_at,id);
  CREATE TABLE audit_logs(id,actor_id,action,subject_type,subject_id,created_at);
  INSERT INTO users VALUES('fictional','Sample','active');
  INSERT INTO company_payment_accounts VALUES ('account',0,'version',1);
  INSERT INTO company_payment_account_versions VALUES ('version','account',1,0,'draft','{"holder":"Fictional","bank":"Demo bank","accountNumber":"FAKE-ONLY-1234","currency":"NPR","purpose":"both"}','FICTIONAL-EVIDENCE','[]','fictional',1,NULL,NULL,NULL);
  INSERT INTO company_payment_account_current VALUES (NULL,0,'NPR');
  `);
  sqlite.prepare('INSERT INTO user_roles VALUES (?,?)').run('fictional', role);
  const reads = [];
  const database = {
    prepare(sql) {
      reads.push(sql);
      const statement = sqlite.prepare(sql);
      let params = [];
      return {
        bind(...args) {
          params = args;
          return this;
        },
        all() {
          return { results: statement.all(...params) };
        },
        first() {
          return statement.get(...params) ?? null;
        },
        run() {
          return statement.run(...params);
        },
      };
    },
    batch(actions) {
      sqlite.exec('BEGIN');
      try {
        for (const action of actions) action.run();
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const actor = {
    id: 'fictional',
    role,
    permissions: ['business_settings.view'],
  };
  const BusinessSettingsPage = load(
    join(root, 'app/admin/business-settings/page.tsx'),
    {
      'cloudflare:workers': {
        env: {
          NODE_ENV: 'development',
          HASTABAZAAR_RUNTIME_ENV: 'local_staging',
        },
      },
      'next/link': ({ href, children }) =>
        React.createElement('a', { href }, children),
      '@/components/admin/business-settings-manager': {
        BusinessSettingsManager: ({ initialKey }) =>
          React.createElement('main', {}, initialKey ?? 'settings'),
      },
      '@/components/admin/common-fee-policy': { CommonFeePolicy: () => null },
      '@/components/admin/company-bank-accounts': bank,
      '@/components/admin/page-help': {
        AdminPageTitle: ({ children }) => children,
      },
      '@/components/admin/staff-form-history-links': {
        StaffFormHistoryLinks: () => null,
      },
      '@/lib/auth/staff': {
        requireStaffPage: async (path, permission) => {
          assert.equal(path, '/admin/business-settings');
          assert.equal(permission, 'business_settings.view');
          return actor;
        },
      },
      '@/lib/commission/coordinated-policy': {
        getCommonFeeState: async () => null,
      },
      '@/lib/configuration/definitions': {
        businessSettingDefinitions: [
          'price_addition_policy',
          'general',
          'support_ai_replies_enabled',
        ].map((key) => ({ key, affectedSurfaces: [] })),
      },
      '@/lib/db/d1': { requireDatabase: () => database },
      '@/lib/db/repositories/business-settings': {
        getBusinessSettingForManagement: async () => ({ value: false }),
        listBusinessSettingHistory: async () => [],
      },
      '@/lib/products/price-addition-access': {
        priceAdditionAccess: async () => null,
      },
      '@/lib/marketplace/permissions': permissions,
      '@/lib/returns/purchase-windows': {
        displayWindows: async () => ({ generalRequestWindowDays: 7 }),
      },
      '@/lib/marketplace/policy': {
        phaseOneMarketplacePolicy: {
          value: { returns: { generalRequestWindowDays: 1 } },
        },
      },
      '@/lib/payments/company-accounts': { getCompanyAccountWorkspace },
      '@/lib/staging/environment': {
        resolveRuntimeEnvironment: () => ({ simulationAllowed: true }),
      },
      '@/lib/products/listing-ai': {
        listingAiConfig: () => undefined,
        listingAiUsage: async () => null,
      },
      '@/lib/support/ai-replies': {},
    },
  ).default;
  return {
    sqlite,
    reads,
    render: async (params) =>
      renderToStaticMarkup(
        await BusinessSettingsPage(
          params ? { searchParams: Promise.resolve(params) } : {},
        ),
      ),
    audits: () =>
      sqlite
        .prepare(
          "SELECT * FROM audit_logs WHERE action='company.account.evidence_viewed'",
        )
        .all(),
  };
}
const explicit = { setting: 'company-bank-accounts' };
const queue = '/admin/review-queue?open=1';
void test('ordinary, price, AI, invalid and ambiguous settings have no bank access or audit', async (t) => {
  const f = fixture(t);
  for (const params of [
    undefined,
    {},
    { setting: 'price_addition_policy' },
    { setting: 'support_ai_replies_enabled' },
    { setting: 'bad' },
    { setting: ['company-bank-accounts', 'price_addition_policy'] },
    { returnTo: queue },
  ]) {
    const html = await f.render(params);
    assert.doesNotMatch(html, /FICTIONAL-EVIDENCE|FAKE-ONLY-1234/);
    assert.match(html, /id="company-bank-accounts"/);
    const [link] = [
      ...html.matchAll(
        /<a [^>]*href="([^"]+)"[^>]*>Open company bank accounts<\/a>/g,
      ),
    ];
    assert.ok(link);
    const target = new URL(
      link[1].replaceAll('&amp;', '&'),
      'https://fixture.test',
    );
    assert.equal(target.origin, 'https://fixture.test');
    assert.equal(target.pathname, '/admin/business-settings');
    assert.equal(target.searchParams.get('setting'), 'company-bank-accounts');
    assert.equal(target.searchParams.get('returnTo'), params?.returnTo ?? null);
    if (params?.setting === 'price_addition_policy')
      assert.match(html, /<main>price_addition_policy<\/main>/);
  }
  assert.equal(f.reads.length, 0);
  assert.equal(f.audits().length, 0);
});
void test('explicit bank page renders and audits one view per successful load, with return navigation', async (t) => {
  const f = fixture(t);
  const html = await f.render({ ...explicit, returnTo: queue });
  assert.match(html, /FICTIONAL-EVIDENCE/);
  assert.equal(f.audits().length, 1);
  assert.equal(f.audits()[0].actor_id, 'fictional');
  assert.doesNotMatch(html, /<main>/);
  assert.match(html, /Back to business settings/);
  assert.match(html, /href="\/admin\/review-queue\?open=1"/);
  const reload = await f.render({
    ...explicit,
    returnTo: 'https://example.invalid/',
  });
  assert.doesNotMatch(reload, /example.invalid/);
  assert.equal(f.audits().length, 2);
  await f.render({ setting: 'price_addition_policy' });
  assert.equal(f.audits().length, 2);
});
void test('delegated admin with view access cannot open the workspace by direct request', async (t) => {
  const f = fixture(t, 'admin');
  const html = await f.render(explicit);
  assert.doesNotMatch(
    html,
    /company-bank-accounts|FICTIONAL-EVIDENCE|FAKE-ONLY-1234/,
  );
  assert.equal(f.reads.length, 0);
  assert.equal(f.audits().length, 0);
});
void test('stale role is rejected by the repository', async (t) => {
  const f = fixture(t);
  f.sqlite.exec("UPDATE user_roles SET role='admin'");
  const html = await f.render(explicit);
  assert.match(html, /records are unavailable/);
  assert.doesNotMatch(html, /FICTIONAL-EVIDENCE|FAKE-ONLY-1234/);
  assert.equal(f.audits().length, 0);
});
void test('audit failure withholds the evidence', async (t) => {
  const f = fixture(t);
  f.sqlite.exec(
    "CREATE TRIGGER audit_failure BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'fictional outage'); END",
  );
  const html = await f.render(explicit);
  assert.match(html, /records are unavailable/);
  assert.doesNotMatch(html, /FICTIONAL-EVIDENCE|FAKE-ONLY-1234/);
  assert.equal(f.audits().length, 0);
});
