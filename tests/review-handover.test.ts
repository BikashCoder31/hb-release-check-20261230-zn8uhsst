import assert from 'node:assert/strict';
import test from 'node:test';
import { post, state } from './helpers/cancellation-fulfillment-fixture';
import { reviewHandoverFixture } from './helpers/review-handover-fixture';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { reviewHandoverDesk } from '../lib/workflows/review-tasks';

async function setup() {
  const f = await reviewHandoverFixture();
  state.db = f.db;
  const { POST } = await import('../app/api/admin/review-tasks/route');
  const input = {
    taskId: f.taskId,
    requestId: 'handover-fixture',
    ownerId: 'delegate',
    expectedRevision: '0',
    reason: 'My shift is ending.',
    nextStep: 'Check the submitted application.',
  };
  const submit = (
    patch: Record<string, unknown> = {},
    user = 'reviewer',
    intended = user,
  ) => {
    state.actor = user;
    return POST(
      post('/api/admin/review-tasks', { ...input, ...patch }, intended),
    );
  };
  const desk = (actorId = 'reviewer') =>
    reviewHandoverDesk(f.db, actorId, f.taskId);
  const pause = async (starts: number | null = null) =>
    saveControl(f.db, 'reviewer', {
      key: 'reviewHandovers',
      revision: (await readControl(f.db, 'reviewHandovers')).setting.revision,
      currentStart: null,
      starts,
      reason: 'Test the exact handover cutoff.',
      rule: { mode: 'paused', shops: [], checks: [] },
    });
  const count = () =>
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM notification_messages WHERE template_key='business.workflow.assignment'",
      )
      .get()?.n;
  const dispose = () => {
    state.db = null;
    f.dispose();
  };
  return { ...f, desk, input, submit, pause, count, dispose };
}

void test('only eligible staff can receive an assignment. The original source, access and deadlines stay intact and duplicate requests do not send new notices', async () => {
  const f = await setup();
  try {
    const opened = await f.desk();
    assert.deepEqual(opened.form?.options, [
      { id: 'delegate', name: 'Fictional delegate' },
    ]);
    assert.doesNotMatch(
      JSON.stringify(opened),
      /@local|observer|seller.application.review/,
    );
    await assert.rejects(f.desk('observer'), /permission/);
    const original = () => [
      f.sqlite
        .prepare(
          'SELECT source_revision,started_at,due_at FROM review_tasks WHERE id=?',
        )
        .get(f.taskId),
      f.sqlite
        .prepare(
          "SELECT application_stage FROM seller_participation_profiles WHERE seller_id='maker'",
        )
        .get(),
      f.sqlite.prepare('SELECT * FROM staff_permission_profiles').all(),
    ];
    const before = original();
    assert.equal((await f.submit({}, 'reviewer', 'delegate')).status, 403);
    assert.equal((await f.submit({}, 'reviewer', '')).status, 403);
    assert.equal((await f.submit({ ownerId: 'observer' })).status, 409);
    assert.equal((await f.submit({ nextStep: 'short' })).status, 409);
    assert.equal((await f.submit({ nextStep: undefined })).status, 409);
    assert.equal((await f.submit({ ownerId: 'reviewer' })).status, 409);
    assert.equal((await f.submit({ expectedRevision: '1' })).status, 409);
    const saved = await f.submit();
    assert.equal(saved.status, 200, await saved.text());
    const count = f.count();
    assert.ok(Number(count) > 0);
    const desk = await f.desk('delegate');
    assert.equal(desk.currentOwner, 'Fictional delegate');
    assert.equal(desk.history[0].nextStep, f.input.nextStep);
    assert.equal(desk.history[0].actor, 'Fictional reviewer');
    assert.equal(desk.history[0].reason, f.input.reason);
    assert.equal(desk.history[0].to, desk.currentOwner);
    assert.equal(desk.history[0].from, 'Unassigned');
    assert.deepEqual(original(), before);
    assert.deepEqual(
      f.sqlite
        .prepare(
          "SELECT subject_en,body_en FROM notification_messages WHERE template_key='business.workflow.assignment'",
        )
        .all()
        .filter((r) => String(r.body_en).includes(f.input.nextStep)),
      [],
    );
    await f.pause();
    assert.equal((await f.desk('delegate')).form, null);
    assert.equal((await f.submit()).status, 200);
    assert.equal(
      (
        await f.submit(
          {
            requestId: 'another-request',
            expectedRevision: '1',
            ownerId: 'reviewer',
          },
          'delegate',
        )
      ).status,
      409,
    );
    assert.equal((await f.desk()).history.length, 1);
    assert.equal(f.count(), count);
    f.sqlite
      .prepare(
        "UPDATE staff_permission_profiles SET permissions_json='[]' WHERE user_id='delegate'",
      )
      .run();
    await assert.rejects(f.desk('delegate'), /permission/);
  } finally {
    f.dispose();
  }
});

void test('a new absence or removed permission at commit prevents a stale handover', async () => {
  const f = await setup();
  try {
    const batch = f.db.batch.bind(f.db);
    const race = async (interrupt: () => void) => {
      f.db.batch = async (statements) => {
        f.db.batch = batch;
        interrupt();
        return batch(statements);
      };
      const result = await f.submit();
      assert.equal(result.status, 409, await result.text());
      assert.equal(f.count(), 0);
      assert.equal((await f.desk()).history.length, 0);
    };
    await race(() =>
      f.sqlite
        .prepare(
          "UPDATE staff_permission_profiles SET permissions_json='[]' WHERE user_id='delegate'",
        )
        .run(),
    );
    assert.deepEqual((await f.desk()).form?.options, []);
    f.sqlite
      .prepare(
        "UPDATE staff_permission_profiles SET permissions_json='[\"seller.application.review\"]' WHERE user_id='delegate'",
      )
      .run();
    await race(() =>
      f.sqlite
        .prepare(`INSERT INTO team_availability(id,user_id,starts_at,ends_at,available,reason,revision,actor_id,created_at)
     VALUES('away','delegate',?,?,0,'Fictional absence',1,'reviewer',?)`)
        .run(f.now - 100, f.now + 1000000, f.now),
    );
    assert.deepEqual((await f.desk()).form?.options, []);
  } finally {
    f.dispose();
  }
});

void test('a scheduled pause at the commit boundary rolls back the assignment, history and notices', async () => {
  const f = await setup();
  try {
    const cutoff = Date.now() + 600000;
    await f.pause(cutoff);
    assert.ok((await f.desk()).form?.options.length);
    f.sqlite.function('strftime', { varargs: true }, (...args) =>
      String(args[0]) === '%s'
        ? String(Math.floor(cutoff / 1000))
        : ((cutoff % 60000) / 1000).toFixed(3).padStart(6, '0'),
    );
    const result = await f.submit();
    assert.equal(result.status, 409, await result.text());
    assert.equal(f.count(), 0);
    assert.equal(
      f.sqlite
        .prepare('SELECT owner_id FROM review_tasks WHERE id=?')
        .get(f.taskId)?.owner_id,
      null,
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_logs WHERE subject_id=? AND action='review_task.assigned'",
        )
        .get(f.taskId)?.n,
      0,
    );
  } finally {
    f.dispose();
  }
});
