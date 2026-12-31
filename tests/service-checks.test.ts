import assert from 'node:assert/strict';
import test from 'node:test';
import { origin, path, serviceFixture } from './helpers/service-checks-fixture';
import { snapshotRecords } from '../scripts/staging/rehearse-local-0183.mjs';
import { stagingMailOrigin } from '../lib/email/staging-qa-recipients.mjs';

void test('Super Admin practice checks reuse the local launcher, exercise both services and leave no records', async (t) => {
  const f = await serviceFixture();
  t.after(f.dispose);
  const before = snapshotRecords(f.sqlite);
  const view = await f.read();
  assert.equal(view.local, true);
  assert.equal(view.separateMailLog, false);
  assert.equal(view.setup.practiceRegistrations, true);
  assert.equal(view.setup.conversions, false);
  assert.equal(view.setup.registrationUploads, false);
  assert.equal(view.mail?.eligible, true);
  assert.equal(view.payment?.qr, true);
  assert.equal(view.payment.bank, true);
  assert.equal(view.setup.feeRecords, 'absent');
  assert.equal(view.setup.pointRecords, 'absent');
  assert.ok(view.documents);
  assert.doesNotMatch(
    JSON.stringify(view),
    /Fictional origin|@|credentials|privateKey|MEDIA|accountNumber|traceId|receiptId/i,
  );
  for (const task of ['email', 'payment', 'email', 'payment']) {
    const res = await f.POST(
      new Request(origin + '/api' + path, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          'X-Hastabazaar-Actor': f.actor,
        },
        body: JSON.stringify({ task }),
      }),
    );
    assert.equal(res.status, 200, await res.clone().text());
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    const data = (await res.json()) as {
      task: string;
      result: { passed?: boolean; state?: string };
    };
    assert.equal(data.task, task);
    if (task === 'payment')
      assert.equal(data.result.passed, true, JSON.stringify(data));
    else assert.equal(data.result.state, 'passed');
    assert.doesNotMatch(
      JSON.stringify(data),
      /@|fixture@|traceId|example-buyer|receiptId|accountNumber|terminalId|<html/i,
    );
  }
  assert.deepEqual(snapshotRecords(f.sqlite), before);
});

void test('only the exact QA mail origin uses the separate staging log', async (t) => {
  const f = await serviceFixture();
  t.after(f.dispose);
  const before = snapshotRecords(f.sqlite);
  const bindings = f.runtime.bindings;
  const original = bindings.APP_ORIGIN;
  try {
    for (const host of [stagingMailOrigin, stagingMailOrigin + '.example.test']) {
      bindings.APP_ORIGIN = host;
      const view = await f.read();
      assert.equal(view.separateMailLog, host === stagingMailOrigin);
      assert.equal(view.local, false);
      assert.equal(view.mail, null);
    }
  } finally {
    bindings.APP_ORIGIN = original;
  }
  assert.deepEqual(snapshotRecords(f.sqlite), before);
});

void test('sample routes reject mismatched users, non-local requests, added fields and a changed runtime', async (t) => {
  const f = await serviceFixture();
  t.after(f.dispose);
  const post = (body: unknown, source = origin, actor = f.actor, suffix = '') =>
    f.POST(
      new Request(origin + '/api' + path + suffix, {
        method: 'POST',
        headers: {
          origin: source,
          'content-type': 'application/json',
          'X-Hastabazaar-Actor': actor,
        },
        body: JSON.stringify(body),
      }),
    );
  const request = { task: 'email' };
  for (const bad of [
    null,
    [],
    { task: 'pay' },
    { task: 'payment', amount: 10 },
    { task: 'email', to: 'example@local.hastabazaar.test' },
  ]) {
    assert.equal((await post(bad)).status, 400);
  }
  assert.equal((await post(request, origin, f.actor, '?to=test')).status, 400);
  assert.equal((await post('a'.repeat(200))).status, 413);
  assert.equal((await post(request, 'https://other.test')).status, 403);
  assert.equal((await post(request, origin, '')).status, 403);
  assert.equal((await post(request, origin, 'changed')).status, 403);
  f.runtime.bindings.HASTABAZAAR_MAIL_MODE = 'send';
  try {
    assert.equal((await post(request)).status, 403);
    assert.equal((await f.read()).local, false);
  } finally {
    delete f.runtime.bindings.HASTABAZAAR_MAIL_MODE;
  }
  const subject = f.runtime.subject;
  f.runtime.subject = null;
  assert.equal((await post(request)).status, 403);
  f.runtime.subject = subject;
  f.sqlite
    .prepare(
      "UPDATE user_roles SET role='admin' WHERE user_id=? AND role='super_admin'",
    )
    .run(f.actor);
  await assert.rejects(f.read(), /permission/);
  assert.equal((await post({ task: 'payment' })).status, 403);
});
