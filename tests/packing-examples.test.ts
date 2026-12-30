import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fixture,
  post,
  state,
  target,
} from './helpers/cancellation-fulfillment-fixture';
import { readControl, unpack } from '../lib/control-centre/access';
import { initialRule, parseRule } from '../lib/control-centre/features';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { parcelScope } from '../lib/control-centre/parcel-scope';
import { stepsForItems } from '../lib/control-centre/packing';

const wrap = { step: 'Protect the rim', illustration: 'wrap' };
const seal = { step: 'Tape the box', illustration: 'seal' };
const legacy = {
  mode: 'on',
  shops: [],
  checks: [seal.step],
  extraSteps: [{ text: wrap.step, categoryId: 'cups', optional: true }],
};

void test('older checklists are unchanged and only known drawings for unique steps are accepted', () => {
  const saved = { revision: 'older', planned: null, rule: legacy };
  assert.deepEqual(unpack('packing', JSON.stringify(saved)), saved);
  assert.deepEqual(
    parseRule('packing', { ...legacy, packingExamples: [] }),
    legacy,
  );
  const valid = parseRule('packing', {
    ...legacy,
    packingExamples: [wrap, seal],
  });
  assert.deepEqual(valid.packingExamples, [seal, wrap]);
  for (const packingExamples of [
    null,
    {},
    [null],
    [seal, seal],
    [{ ...wrap, step: 'A different task' }],
    [{ ...wrap, url: '/api/product-media/1' }],
    [{ ...wrap, illustration: 'constructor' }],
    [{ ...wrap, illustration: 'https://example.invalid/photo.jpg' }],
    [{ ...wrap, illustration: '/api/seller/orders/1/dispatch-evidence' }],
  ])
    assert.throws(
      () => parseRule('packing', { ...legacy, packingExamples }),
      /illustration/,
    );
  assert.throws(
    () =>
      parseRule('packingPhotos', {
        ...initialRule('packingPhotos'),
        packingExamples: [wrap],
      }),
    /settings/,
  );
});

void test('illustrations follow the selected shop, schedule and category without changing proof or retry data', async () => {
  const f = await fixture();
  try {
    const x = await target(f, 'fulfillment');
    const seller = String(f.rows[0].sellerId);
    const settings = await import('../app/api/admin/control-centre/route');
    const config = {
      key: 'packing',
      revision: null,
      currentStart: null,
      starts: null,
      reason: 'Show how to wrap a cup',
      rule: {
        ...legacy,
        mode: 'selected',
        shops: [seller],
        packingExamples: [seal, wrap],
      },
    };
    const edit = (input: unknown) =>
      settings.POST(post('/api/admin/control-centre', input, state.actor));
    assert.equal((await edit(config)).status, 403);
    state.actor = 'reviewer';
    assert.equal(
      (
        await edit({
          ...config,
          rule: {
            ...config.rule,
            packingExamples: [
              { ...seal, illustration: '/api/review-photos/1' },
            ],
          },
        })
      ).status,
      400,
    );
    const start = Date.now() + 120000;
    const save = await edit({ ...config, starts: start });
    assert.equal(save.status, 200, await save.text());
    const read = (at: number, shop = seller) =>
      readControl(f.db, 'packing', shop, at);
    assert.equal((await read(start - 1)).checklist, undefined);
    assert.equal((await read(start, 'elsewhere')).checklist, undefined);
    const live = await read(start);
    assert.ok(live.checklist);
    const { scope } = await parcelScope(
      f.db,
      f.orderId,
      seller,
      live.setting.rule,
    );
    assert.deepEqual(scope.packingExamples, [seal, wrap]);
    assert.equal(
      stepsForItems(live.checklist, scope, ['other'])?.optional,
      undefined,
    );
    const expected = stepsForItems(live.checklist, scope, [
      String(f.rows[0].id),
    ])!;
    assert.deepEqual(expected.optional, [wrap.step]);
    assert.equal('packingExamples' in expected, false);
    const plan = (await read(start - 1)).setting;
    await saveControl(f.db, 'reviewer', {
      ...config,
      currentStart: start,
      revision: plan.revision,
      rule: { ...config.rule, packingExamples: [wrap] },
    });
    assert.deepEqual((await read(start)).setting.rule.packingExamples, [wrap]);
    assert.ok(
      (await controlPanel(f.db)).history.some(
        (row) =>
          row.starts === start && row.after.packingExamples?.length === 2,
      ),
    );
    state.actor = x.actorId;
    const send = (body: unknown) =>
      x.api.POST(post(x.path, body, x.actorId), x.context);
    assert.equal((await send(x.body)).status, 200);
    const ready = {
      ...x.body,
      action: 'ready_for_pickup',
      requestId: crypto.randomUUID(),
    };
    const current = (await readControl(f.db, 'packing', seller)).checklist!;
    assert.equal((await send({ ...ready, checklist: expected })).status, 409);
    assert.equal(
      (
        await send({
          ...ready,
          checklist: { ...current, packingExamples: [wrap] },
        })
      ).status,
      409,
    );
    const accepted = {
      ...ready,
      checklist: { ...current, optional: [wrap.step] },
    };
    const done = await send(accepted);
    assert.equal(done.status, 200, await done.clone().text());
    await saveControl(f.db, 'reviewer', {
      ...config,
      revision: current.revision,
      rule: { ...legacy, mode: 'off' },
    });
    assert.equal((await read(start)).checklist, undefined);
    assert.deepEqual(await (await send(accepted)).json(), await done.json());
    const audit = f.sqlite
      .prepare(
        "SELECT next_json FROM audit_logs WHERE request_id=? AND action='order.seller.ready_for_pickup'",
      )
      .get(ready.requestId)!;
    assert.deepEqual(
      JSON.parse(String(audit.next_json)).checklist,
      accepted.checklist,
    );
  } finally {
    state.db = null;
    f.dispose();
  }
});
