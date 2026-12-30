import assert from 'node:assert/strict';
import test from 'node:test';
import { captureLocalMail } from '../lib/email/local-capture';
import { localMailCheckStatus, runLocalMailCheck } from '../lib/email/local-mail-check';
import { SIMULATED_RECORD_LABEL } from '../lib/staging/environment';
import { localPreviewBindings } from '../lib/staging/local-preview-bindings';
import { localServiceChecksAllowed, type LocalServiceCheckBindings } from '../lib/staging/service-checks';

const preview = {
  HASTABAZAAR_RUNTIME_ENV: 'local_staging',
  APP_ORIGIN: 'http://localhost:3018',
  NODE_ENV: 'development',
  HASTABAZAAR_MAIL_MODE: 'capture',
  HASTABAZAAR_PAYMENT_MODE: 'simulated',
  HASTABAZAAR_RECIPIENT_DOMAIN: 'local.hastabazaar.test',
};
const worker: LocalServiceCheckBindings = localPreviewBindings(preview, 'serve');

void test('a checked Worker can run a sample without opening a service, account or real mailbox', async t => {
  const accessed: string[] = [];
  function rejectAccess(name: string): never {
    accessed.push(name);
    throw new Error('Forbidden binding');
  }
  const bindings = {
    ...worker,
    get EMAIL() { return rejectAccess('EMAIL'); },
    get DB() { return rejectAccess('DB'); },
    get MEDIA() { return rejectAccess('MEDIA'); },
    get HASTABAZAAR_SECURITY_KEY() { return rejectAccess('key'); },
    get SMTP_PASSWORD() { return rejectAccess('SMTP'); },
  };
  t.mock.method(globalThis, 'fetch', () => rejectAccess('fetch'));
  assert.equal(localServiceChecksAllowed({ ...preview, ...worker }), true);
  const ready = localMailCheckStatus(bindings);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.checkedAt, null);
  const results = await Promise.all([runLocalMailCheck(bindings), runLocalMailCheck(bindings)]);
  for (const result of results) {
    assert.equal(result.state, 'passed');
    assert.equal(result.eligible, true);
    assert.ok(Number.isSafeInteger(result.checkedAt));
    assert.deepEqual(Object.keys(result).sort(), ['checkedAt', 'eligible', 'message', 'state']);
    assert.doesNotMatch(result.message, /@|<preview>|staff access/i);
  }
  assert.deepEqual(localMailCheckStatus(bindings), ready);
  assert.deepEqual(accessed, []);
});

void test('missing launch proof, hosted settings and conflicting modes block status and action', async () => {
  assert.throws(() => localPreviewBindings({ ...preview, APP_ORIGIN: undefined }, 'serve'), /loopback/);
  for (const bindings of [
    {}, preview, localPreviewBindings(preview, 'build'),
    ...Object.keys(preview).filter(key => key !== 'APP_ORIGIN')
      .map(key => localPreviewBindings({ ...preview, [key]: undefined }, 'serve')),
    ...[
      { APP_ORIGIN: undefined }, { HASTABAZAAR_RUNTIME_ENV: undefined },
      { HASTABAZAAR_LOCAL_INVOICE_TEST: 'off' }, { HASTABAZAAR_RUNTIME_ENV: 'production' },
      { APP_ORIGIN: 'http://localhost:3019' }, { APP_ORIGIN: 'https://hosted.example.test' },
      { NODE_ENV: 'production' }, { NODE_ENV: 'test' }, { HASTABAZAAR_MAIL_MODE: 'smtp' },
      { HASTABAZAAR_PAYMENT_MODE: 'live' }, { HASTABAZAAR_RECIPIENT_DOMAIN: 'other.test' },
      { DEPLOY_TARGET: 'babal' }, { HATSKALA_STAGING_NATIVE: '1' },
      { VERCEL_ENV: 'production' }, { CF_PAGES: '1' }, { CLOUDFLARE_ENV: 'preview' },
    ].map(conflict => ({ ...worker, ...conflict })),
  ]) {
    const result = localMailCheckStatus(bindings);
    assert.equal(result.eligible, false);
    assert.equal(result.state, 'blocked');
    assert.equal(result.checkedAt, null);
    assert.deepEqual(await runLocalMailCheck(bindings), result);
  }
});

void test('a conflicting process overrides an otherwise valid Worker marker', () => {
  for (const [key, value] of Object.entries({
    NODE_ENV: 'production', VITE_USER_NODE_ENV: 'production', HASTABAZAAR_LOCAL_INVOICE_TEST: 'off',
    HASTABAZAAR_RUNTIME_ENV: 'production', APP_ORIGIN: 'https://hosted.example.test',
    HASTABAZAAR_MAIL_MODE: 'send', HASTABAZAAR_PAYMENT_MODE: 'live', HASTABAZAAR_RECIPIENT_DOMAIN: 'other.test',
  })) {
    const before = process.env[key];
    try {
      process.env[key] = value;
      assert.equal(localServiceChecksAllowed(worker), false);
    } finally {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  }
});

void test('capture preserves the local file format and waits for handoff and storage before success', async () => {
  const message = { to: 'sample@local.hastabazaar.test', subject: 'Example', text: 'Text', html: '<p>Text</p>' };
  const events: string[] = [];
  const context = {
    messageId: 'message', deliveryId: 'delivery', attemptId: 'attempt',
    async beforeHandoff() { events.push('handoff'); },
  };
  const result = await captureLocalMail(message, context, {
    receipt: 'unused',
    async write(contents) {
      events.push('write');
      const { capturedAt, ...record } = JSON.parse(contents);
      assert.ok(Number.isSafeInteger(capturedAt));
      assert.deepEqual(record, {
        ...message, messageId: 'message', deliveryId: 'delivery', attemptId: 'attempt',
        simulationLabel: SIMULATED_RECORD_LABEL,
      });
      assert.ok(contents.endsWith('\n'));
    },
  });
  assert.deepEqual(result, { outcome: 'captured', transport: 'capture', receipt: 'attempt' });
  assert.deepEqual(events, ['handoff', 'write']);
  await assert.rejects(captureLocalMail(message, undefined, {
    receipt: 'missing', async write() { throw new Error('Write failed'); },
  }), /Write failed/);
});

void test('a damaged capture fails privately and a clean retry checks a new sample', async t => {
  const read = t.mock.method(JSON, 'parse', () => { throw new Error('Private capture detail'); });
  const result = await runLocalMailCheck(worker);
  read.mock.restore();
  assert.equal(result.state, 'failed');
  assert.equal(result.eligible, true);
  assert.ok(Number.isSafeInteger(result.checkedAt));
  assert.doesNotMatch(result.message, /private capture detail|@|<preview>/i);
  assert.equal((await runLocalMailCheck(worker)).state, 'passed');
});

void test('the check detects a wrong recipient, lost text, unescaped HTML and missing simulation label', async t => {
  const parse = JSON.parse;
  for (const change of [
    { to: 'other@local.hastabazaar.test' }, { text: '' }, { html: '<preview>' },
    { simulationLabel: undefined }, { subject: ' ' },
  ]) {
    const read = t.mock.method(JSON, 'parse', (contents: string) => ({ ...parse(contents), ...change }));
    const result = await runLocalMailCheck(worker);
    read.mock.restore();
    assert.equal(result.state, 'failed');
    assert.doesNotMatch(result.message, /@|<preview>/i);
  }
});
