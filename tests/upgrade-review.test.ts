import assert from 'node:assert/strict';
import test from 'node:test';
import { saveControl } from '../lib/control-centre/management';
import { readControl } from '../lib/control-centre/access';
import {
  changeUpgradeReview,
  getUpgradeReview,
  type UpgradeReview,
} from '../lib/managed-commerce/upgrade-review';
import {
  SIMULATED_RECORD_LABEL,
  resolveRuntimeEnvironment,
} from '../lib/staging/environment';
import { registrationEntry } from '../lib/managed-commerce/conversion-queue';
import { earnedMaker } from './helpers/company-store-financial-fixture';

async function fixture() {
  const f = await earnedMaker();
  const { db, sqlite, sellerId } = f;
  assert.ok(
    sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  const owner = {
    sellerId,
    actorId: f.actorId,
    now: Date.now(),
    staff: false,
    environment: f.activation.environment,
  };
  const staff = { ...owner, actorId: 'reviewer', staff: true };
  async function set(mode: string, starts: number | null = null) {
    const { setting } = await readControl(db, 'upgradeReview', sellerId);
    await saveControl(db, staff.actorId, {
      key: 'upgradeReview',
      revision: setting.revision,
      currentStart: setting.planned?.at ?? null,
      starts,
      reason: 'Check the selected maker in a private fixture.',
      rule: { mode, shops: mode === 'selected' ? [sellerId] : [], checks: [] },
    });
  }
  const read = async (ctx = owner) => {
    const review = await getUpgradeReview(db, ctx);
    assert.ok(review);
    return review;
  };
  const command = async (ctx: typeof owner, body: Record<string, unknown>) => {
    const review = await changeUpgradeReview(db, ctx, body);
    assert.ok(review);
    return review;
  };
  return { ...f, owner, staff, set, read, command };
}
const step = (v: UpgradeReview, action: string) => ({
  action,
  requestId: crypto.randomUUID(),
  revision: v.revision,
  fingerprint: v.report.fingerprint,
  ...(action === 'request'
    ? { basis: 'owner', consent: true }
    : action === 'cancel'
      ? {}
      : {
          note: 'Please check your current business certificate.',
          checked: true,
        }),
});
void test('shop pilot, own request, independent reports and corrections survive pause without changing the shop or money', async () => {
  const f = await fixture();
  try {
    const { owner, staff, read, set, db, sqlite, command } = f;
    const facts = () =>
      [
        'seller_profiles',
        'seller_participation_profiles',
        'seller_documents',
        'products',
        'order_items',
        'managed_commercial_snapshots',
        'managed_entitlements',
        'managed_payouts',
        'seller_beneficiary_versions',
        'seller_route_transition_applications',
      ].map((table) => sqlite.prepare('SELECT * FROM ' + table).all());
    const before = facts();
    assert.equal(await getUpgradeReview(db, owner), null);
    await assert.rejects(command(owner, { action: 'request' }), /available/);
    await set('selected');
    assert.equal(
      (await readControl(db, 'upgradeReview', 'other')).enabled,
      false,
    );
    const initial = await read();
    assert.equal(initial.report.impact.sampleLines, 1);
    assert.equal(initial.report.impact.liveLines, 0);
    assert.equal(initial.report.impact.listings, 1);
    assert.equal(initial.report.impact.earnings, 1);
    assert.match(initial.report.issues.join(' '), /business PAN/);
    assert.doesNotMatch(
      JSON.stringify(initial),
      /PRIVATE-GOVERNMENT|private\/seller|BENEFICIARY:|buyer@/,
    );
    const submit = step(initial, 'request');
    await assert.rejects(
      command({ ...owner, actorId: 'reviewer' }, submit),
      /available/,
    );
    await assert.rejects(
      command(owner, { ...submit, consent: false }),
      /agree/,
    );
    await assert.rejects(
      command(owner, { ...submit, activate: true }),
      /fields/,
    );
    const pending = await command(owner, submit);
    assert.equal((await command(owner, submit)).revision, pending.revision);
    await assert.rejects(command(owner, step(pending, 'request')), /changed/);
    await assert.rejects(
      command(owner, { ...submit, basis: 'business' }),
      /changed/,
    );
    await assert.rejects(
      command({ ...owner, staff: true }, step(pending, 'report')),
      /available/,
    );
    await assert.rejects(
      command(owner, step(pending, 'confirm')),
      /right person/,
    );
    await assert.rejects(command(staff, step(pending, 'confirm')), /missing/);
    await assert.rejects(
      command(staff, { ...step(pending, 'report'), checked: false }),
      /confirm/,
    );
    const native = {
      ...owner,
      environment: resolveRuntimeEnvironment({
        runtimeEnvironment: 'production',
      }),
    };
    assert.equal((await read(native)).history.length, 0);
    await set('off');
    const corrected = await command(staff, step(pending, 'correct'));
    assert.equal(corrected.open, false);
    const again = await command(owner, step(corrected, 'request'));
    await assert.rejects(command(staff, step(pending, 'report')), /changed/);
    const receipt = await command(staff, step(again, 'report'));
    assert.deepEqual(
      receipt.history.map((r) => r.action),
      ['report', 'request', 'correct', 'request'],
    );
    assert.deepEqual((await read()).history, receipt.history);
    await assert.rejects(command(owner, step(receipt, 'request')), /changed/);
    const events = sqlite
      .prepare(
        "SELECT command_result_json AS value FROM audit_logs WHERE subject_type='practice_upgrade_check'",
      )
      .all();
    assert.equal(events.length, 4);
    for (const event of events) {
      const record = JSON.parse(String(event.value));
      assert.equal(record.simulationLabel, SIMULATED_RECORD_LABEL);
      assert.equal(record.activation, false);
    }
    assert.deepEqual(facts(), before);
  } finally {
    f.sqlite.close();
  }
});
void test('new requests and decisions recheck controls, cart changes, current staff and private evidence inside the transaction', async () => {
  const f = await fixture();
  try {
    const { owner, staff, read, set, sqlite, command } = f;
    await set('on');
    const initial = await read();
    f.setBeforeBatch(() => set('off'));
    await assert.rejects(command(owner, step(initial, 'request')), /changed/);
    await set('on');
    const pending = await command(owner, step(await read(), 'request'));
    f.setBeforeBatch(() => {
      sqlite.exec(`INSERT INTO carts(id,user_id,created_at,updated_at) VALUES('basket','buyer',1,1);
    INSERT INTO cart_items(id,cart_id,product_id,quantity,created_at,updated_at) VALUES('private-item','basket','cup',1,1,1);`);
    });
    await assert.rejects(command(staff, step(pending, 'report')), /changed/);
    const cart = await read(staff);
    assert.equal(cart.report.impact.cartLines, 1);
    assert.doesNotMatch(JSON.stringify(cart), /private-item|basket/);
    f.setBeforeBatch(() => {
      sqlite.exec(
        "UPDATE seller_documents SET valid_until=1 WHERE kind='representative_identity'",
      );
    });
    await assert.rejects(command(staff, step(cart, 'report')), /changed/);
    const expired = await read(staff);
    assert.match(expired.report.issues.join(' '), /current ID/);
    f.setBeforeBatch(() => {
      sqlite.exec("UPDATE users SET status='disabled' WHERE id='reviewer'");
    });
    await assert.rejects(command(staff, step(expired, 'correct')), /changed/);
    const closed = await command(owner, step(pending, 'cancel'));
    assert.deepEqual(
      closed.history.map((r) => r.action),
      ['cancel', 'request'],
    );
    assert.equal(
      sqlite.prepare('SELECT quantity FROM cart_items').get()?.quantity,
      1,
    );
  } finally {
    f.sqlite.close();
  }
});
void test('scheduled checks take effect for the selected shop only and a future screen cannot save early', async () => {
  const f = await fixture();
  try {
    const starts = Date.now() + 300_000;
    await f.set('selected', starts);
    assert.equal(
      await getUpgradeReview(f.db, { ...f.owner, now: starts - 1 }),
      null,
    );
    const future = { ...f.owner, now: starts };
    const view = await f.read(future);
    await assert.rejects(f.command(future, step(view, 'request')), /changed/);
    await f.set('off');
    assert.equal(await getUpgradeReview(f.db, future), null);
  } finally {
    f.sqlite.close();
  }
});

void test('a complete native record can clear the check without a minimum sale or creating an activation, agreement or fee', async () => {
  const { companyStoreMakerFixture } =
    await import('./helpers/company-store-maker-fixture');
  const { verifiedPayoutSources } =
    await import('./helpers/verified-payout-sources');
  const f = await companyStoreMakerFixture();
  const { sqlite, db, sellerId } = f;
  try {
    assert.ok(
      sqlite
        .prepare('PRAGMA database_list')
        .all()
        .every((row) => row.file === ''),
    );
    sqlite.exec(`UPDATE seller_participation_profiles SET application_stage='active' WHERE seller_id='maker';
   UPDATE seller_profiles SET registration_authority='Fictional registrar',registration_number='NOT-A-REAL-COMPANY',
     tax_mode='PAN',tax_registration_number='111111111' WHERE id='maker';`);
    for (const kind of ['business_registration', 'pan_certificate']) {
      sqlite
        .prepare(`INSERT INTO seller_documents(id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at,reviewed_at,reviewed_by)
    VALUES(?,?,?,?,'Sample.pdf','application/pdf',200,'verified',1,2,'reviewer')`)
        .run(kind, sellerId, kind, 'private/seller-documents/maker/' + kind);
    }
    await verifiedPayoutSources(f, sellerId);
    await saveControl(db, 'reviewer', {
      key: 'upgradeReview',
      revision: null,
      currentStart: null,
      starts: null,
      reason: 'Allow a fictional shop check.',
      rule: { mode: 'on', shops: [], checks: [] },
    });
    const owner = {
      actorId: f.actorId,
      sellerId,
      staff: false,
      now: Date.now(),
      environment: resolveRuntimeEnvironment({
        runtimeEnvironment: 'production',
      }),
    };
    const staff = { ...owner, staff: true, actorId: 'reviewer' };
    const entry = () => registrationEntry(db, { ...owner, native: true });
    assert.equal(await entry(), 'Check the current shop record');
    const first = await getUpgradeReview(db, owner);
    assert.match(first?.report.issues.join(' ') ?? '', /business PAN/);
    sqlite
      .prepare('INSERT INTO seller_registration_intakes VALUES(?,?,1,?,?,1,1)')
      .run(
        sellerId,
        f.actorId,
        '{}',
        JSON.stringify({ panCertificate: { id: 'pan_certificate' } }),
      );
    const checked = await getUpgradeReview(db, owner);
    assert.ok(checked);
    assert.deepEqual(checked.report.issues, []);
    const pending = await changeUpgradeReview(
      db,
      owner,
      step(checked, 'request'),
    );
    assert.ok(pending);
    const done = await changeUpgradeReview(db, staff, {
      ...step(pending, 'confirm'),
      note: 'The fictional records match this shop.',
    });
    assert.equal(done?.history[0].action, 'confirm');
    assert.equal(done?.simulation, false);
    const { setting } = await readControl(db, 'upgradeReview', sellerId);
    await saveControl(db, 'reviewer', {
      key: 'upgradeReview',
      revision: setting.revision,
      currentStart: null,
      starts: null,
      reason: 'Pause new checks and retain the report.',
      rule: { mode: 'paused', shops: [], checks: [] },
    });
    assert.equal(await entry(), 'Check the current shop record');
    assert.equal(
      sqlite
        .prepare(
          'SELECT participation_route FROM seller_participation_profiles',
        )
        .get()?.participation_route,
      'managed_maker',
    );
    assert.equal(
      sqlite
        .prepare(
          "SELECT count(*) AS total FROM audit_logs WHERE subject_type='seller_upgrade_check'",
        )
        .get()?.total,
      2,
    );
    assert.equal(
      sqlite
        .prepare(
          'SELECT count(*) AS total FROM seller_route_transition_applications',
        )
        .get()?.total,
      0,
    );
  } finally {
    sqlite.close();
  }
});
