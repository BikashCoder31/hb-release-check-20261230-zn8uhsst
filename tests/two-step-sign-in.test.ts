import assert from 'node:assert/strict';
import test from 'node:test';
import { createHostedSessionForUser } from '../lib/auth/hosted-session';
import { securitySignInDestination } from '../lib/auth/sign-in-destination';
import { totpAtCounter } from '../lib/security/crypto';
import { twoStepFixture } from './helpers/two-step-fixture';

type Fixture = Awaited<ReturnType<typeof twoStepFixture>>;

async function begin(f: Fixture) {
  const { setupId, manualKey } = await f.call('setup', {
    password: f.password,
  });
  const input = { setupId, password: f.password };
  const code = totpAtCounter(
    String(manualKey),
    Math.floor(Date.now() / 30_000),
  );
  return { input, code, manualKey };
}
async function prepare(f: Fixture) {
  const { input, code, manualKey } = await begin(f);
  const result = await f.call('confirm', { ...input, code });
  return {
    activate: { ...input, acknowledge: true },
    manualKey,
    codes: result.recoveryCodes as string[],
  };
}

void test('first customer setup can cross a clock tick while registering the account', async (t) => {
  const f = await twoStepFixture('customer');
  t.after(f.dispose);
  let now = Date.now();
  t.mock.method(Date, 'now', () => ++now);
  await begin(f);
  const account = (await f.store.readAccount('person'))!.value;
  assert.ok(account.setup);
  assert.ok(account.updatedAt >= account.createdAt);
});

for (const role of ['customer', 'admin'] as const)
  void test(
    role +
      ' can turn on two-step sign-in, sign in again and turn it off with a fresh factor',
    async (t) => {
      const f = await twoStepFixture(role);
      t.after(f.dispose);
      const { call, password, identity, notices, store } = f;
      assert.equal((await call('status')).status, 'optional');
      assert.ok(await identity());
      const { activate, codes, manualKey } = await prepare(f);
      assert.ok(await identity(), 'unconfirmed setup is optional');
      assert.equal((await call('confirm', activate)).notificationSent, true);
      const active = await call('status');
      assert.equal(active.canDisable, true);
      assert.equal(active.status, 'active');
      assert.match(JSON.stringify(active.history), /security.mfa.enabled/);
      await f.setControl('paused');
      assert.equal(
        await securitySignInDestination(f.db, 'person', '/shop'),
        '/auth/continue?return_to=%2Fshop',
      );
      const token = await createHostedSessionForUser(
        f.db,
        'person',
        Date.now(),
        { mailbox: true },
      );
      f.accept('hastabazaar_session=' + token);
      assert.equal(await identity(), null);
      assert.deepEqual((await call('status')).history, []);
      const auth = await import('../app/auth');
      await assert.rejects(
        auth.requireAuthenticatedUser('/shop'),
        /redirect:\/security\?return_to=%2Fshop/,
      );
      assert.equal(await f.signIn(), '/auth/continue?return_to=%2Fshop');
      assert.equal(await identity(), null);
      assert.equal((await call('status')).passwordVerified, true);
      await call('verify', { code: codes[0], recovery: true });
      assert.ok(await identity());
      const data = {
        password,
        code: codes[1],
        acknowledge: true,
        recovery: true,
        userId: 'owner',
      };
      await call('disable', { ...data, acknowledge: false }, 422);
      await call('disable', { ...data, password: 'wrong' }, 422);
      await call('disable', { ...data, code: codes[0] }, 409);
      assert.equal((await call('disable', data)).notificationSent, true);
      assert.equal((await store.readAccount('owner'))?.value.status, 'pending');
      assert.equal(
        (await store.readAccount('person'))?.value.status,
        'pending',
      );
      assert.equal(
        f.sqlite
          .prepare(
            "SELECT COUNT(*) AS n FROM user_sessions WHERE user_id='person'",
          )
          .get()!.n,
        0,
      );
      await call('disable', data, 401);
      await f.signIn();
      assert.ok(await identity());
      const status = await call('status');
      assert.match(String(status.setupBlocked), /on hold/);
      assert.match(JSON.stringify(status.history), /security.mfa.disabled/);
      assert.deepEqual(
        notices.map((n) => n.to),
        [f.email, f.email],
      );
      const recorded = JSON.stringify([
        notices,
        f.sqlite.prepare('SELECT * FROM audit_logs').all(),
        f.sqlite.prepare('SELECT * FROM form_answer_sets').all(),
      ]);
      for (const secret of [password, String(manualKey), ...codes])
        assert.ok(!recorded.includes(secret));
      f.sqlite.exec("INSERT INTO user_roles VALUES('person','super_admin')");
      assert.equal(
        await identity(),
        null,
        'Opting out while optional cannot waive initial Super Admin checks',
      );
    },
  );

void test('a pause blocks optional setup, confirmation and activation including a change at commit', async (t) => {
  const f = await twoStepFixture('customer');
  t.after(f.dispose);
  const { call, setControl, password } = f;
  await assert.rejects(setControl('paused', null, 'person'));
  await setControl('paused');
  await call('setup', { password }, 409);
  assert.ok(!(await f.store.readManifest())?.value.userIds.includes('person'));
  await setControl('on');
  const { code, input } = await begin(f);
  await setControl('paused');
  await call('confirm', { ...input, code }, 409);
  await setControl('on');
  await call('confirm', { ...input, code });
  const batch = f.db.batch.bind(f.db);
  f.db.batch = async (statements) => {
    f.db.batch = batch;
    await setControl('paused');
    return batch(statements);
  };
  await call('confirm', { ...input, acknowledge: true }, 503);
  await call('confirm', { ...input, acknowledge: true }, 409);
  assert.equal((await f.store.readAccount('person'))?.value.status, 'pending');
  assert.equal(f.notices.length, 0);
  assert.ok(await f.identity());
  await setControl('on');
  await call('confirm', { ...input, acknowledge: true });
  await call('confirm', { ...input, acknowledge: true }, 409);
  assert.equal(f.notices.length, 1);
});

void test('customer setup protects email ownership, keeps first password with the email flow and rechecks the role', async (t) => {
  const f = await twoStepFixture('customer');
  t.after(f.dispose);
  const { sqlite, call, password } = f;
  sqlite.exec(
    "UPDATE account_email_verifications SET email='old@local.hastabazaar.test'",
  );
  assert.match(
    String((await call('status')).setupBlocked),
    /Verify your email/,
  );
  await call('setup', { password }, 409);
  await call('bootstrap', { action: 'request' }, 422);
  sqlite.prepare('UPDATE account_email_verifications SET email=?').run(f.email);
  const { activate } = await prepare(f);
  sqlite.exec(`CREATE TRIGGER role_drift AFTER UPDATE ON marketplace_settings WHEN NEW.key='auth-private:account:person'
    BEGIN INSERT INTO user_roles VALUES ('person','super_admin'); END`);
  await call('confirm', activate, 503);
  assert.equal((await f.store.readAccount('person'))?.value.status, 'pending');
  assert.equal(f.notices.length, 0);
});

void test('a scheduled pause applies to sellers and leaves existing factors and replacement available', async (t) => {
  const f = await twoStepFixture('seller');
  t.after(f.dispose);
  const { call, password, setControl } = f;
  const at = Date.now() + 400;
  await setControl('paused', at);
  assert.equal((await call('status')).setupBlocked, null);
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, at - Date.now()) + 5),
  );
  await call('setup', { password }, 409);
  await setControl('on');
  await call('confirm', (await prepare(f)).activate);
  await setControl('paused');
  assert.equal((await call('status')).setupBlocked, null);
  await call('confirm', (await prepare(f)).activate);
  assert.match(
    JSON.stringify((await call('status')).history),
    /security.mfa.replaced/,
  );
  assert.equal(f.notices.length, 2);
});

void test('initial Super Admin enrollment remains required and available during a pause', async (t) => {
  const f = await twoStepFixture('super_admin', { pauseBeforeEnrollment: true });
  t.after(f.dispose);
  assert.equal(await f.identity(), null);
  assert.equal((await f.call('status')).mfaRequired, true);
  await f.call('confirm', (await prepare(f)).activate);
  assert.ok(await f.identity());
});
