import assert from 'node:assert/strict';
import test from 'node:test';
import { putSellerProof, sellerProofId } from '../lib/sellers/proof-storage';
import { readControl } from '../lib/control-centre/access';
import { proofRecordSummary } from '../lib/sellers/proof-maintenance';
import {
  activeProof,
  copyKey,
  getCurrentSellerProof,
} from '../lib/sellers/proof-current';
import {
  validateNativeReceipt,
  type NativeReceiptRow,
} from '../lib/operations/native-form-health';
import {
  proofFixture,
  makeKey,
  previewOrigin,
} from './helpers/proof-maintenance-fixture';

void test('record totals cover all pages, count retained originals and flag incomplete or damaged evidence without opening storage', async () => {
  const f = await proofFixture();
  try {
    const { db, sqlite, calls } = f;
    const summary = async () => {
      const before = sqlite.prepare('SELECT total_changes() AS n').get()!.n;
      const reads = calls.gets.length;
      const result = await proofRecordSummary(db);
      assert.equal(
        sqlite.prepare('SELECT total_changes() AS n').get()!.n,
        before,
      );
      assert.equal(calls.gets.length, reads);
      return result;
    };
    const baseline = {
      total: 1,
      older: 1,
      protected: 0,
      review: 0,
      retainedPlain: 1,
      pending: 0,
    };
    assert.deepEqual(await summary(), baseline);
    await f.control('on');
    await f.run('person', 'protect');
    const insert = sqlite.prepare(
      "INSERT INTO seller_documents VALUES (?,'second',?,'sample.pdf','application/pdf',42,'pan_certificate',1,'verified')",
    );
    for (let index = 0; index < 12; index++) {
      const id = sellerProofId(f.bindings, crypto.randomUUID());
      insert.run(id, 'private/seller-documents/second/' + id);
    }
    const mixed = { ...baseline, total: 13, protected: 12, pending: 1 };
    assert.deepEqual(await summary(), mixed);
    const listed = await f.info('owner');
    assert.equal(listed.pages, 2);
    assert.equal(listed.rows[0].id, f.documentId);
    await f.run('owner', 'approve');
    assert.deepEqual(await summary(), {
      ...mixed,
      pending: 0,
      older: 0,
      protected: 13,
    });
    const broken = { ...mixed, pending: 0, older: 0, review: 1 };
    sqlite.exec(
      "UPDATE audit_logs SET next_json='{' WHERE action='proof.activated.saved'",
    );
    assert.deepEqual(await summary(), broken);
    sqlite.exec(
      "UPDATE audit_logs SET action='simulation.missing' WHERE action='proof.activated.saved'",
    );
    assert.deepEqual(await summary(), broken);
    insert.run('misplaced', 'private/seller-documents/other/misplaced');
    assert.deepEqual(await summary(), {
      ...broken,
      total: 14,
      review: 2,
      retainedPlain: 2,
    });
  } finally {
    f.dispose();
  }
});

void test('pause blocks every check or switch but a fresh, authenticated cancellation needs no keys, second reviewer or storage', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    await f.run('person', 'protect');
    const old = await f.command('cancel');
    const before = f.calls.gets.length;
    await f.control('off');
    assert.equal((await f.submit('person', old)).status, 409);
    await f.run('owner', 'approve', 409);
    await f.run('person', 'protect', 409);
    await f.run('owner', 'check', 409);
    f.sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='person'");
    delete f.bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS;
    delete f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS;
    delete f.bindings.MEDIA;
    assert.equal((await proofRecordSummary(f.db)).pending, 1);
    const cancel = {
      ...old,
      requestId: crypto.randomUUID(),
      controlRevision: (await f.info('owner')).revision,
    };
    assert.equal(
      (await f.submit('owner', { ...cancel, password: 'incorrect' })).status,
      422,
    );
    assert.equal((await f.submit('owner', cancel)).status, 200);
    assert.equal((await f.submit('owner', cancel)).status, 200);
    assert.equal((await proofRecordSummary(f.db)).pending, 0);
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_logs WHERE action='proof.cancelled.saved'",
        )
        .get()!.n,
      1,
    );
    assert.equal(f.calls.gets.length, before);
    assert.equal(f.files.size, 1);
  } finally {
    f.dispose();
  }
});

void test('only checked local Super Admins can practice. No configured keys, files, saved status or control changes enter a practice run', async () => {
  const f = await proofFixture(true);
  try {
    const { bindings, sqlite, practice } = f;
    const url = previewOrigin + '/api/admin/proof-maintenance';
    const untouched = () =>
      sqlite.prepare('SELECT total_changes() AS n').get()!.n;
    delete bindings.HASTABAZAAR_LOCAL_INVOICE_TEST;
    assert.equal((await practice('person')).status, 404);
    bindings.HASTABAZAAR_LOCAL_INVOICE_TEST = 'on';
    bindings.NODE_ENV = 'production';
    assert.equal((await practice('person')).status, 404);
    delete bindings.NODE_ENV;
    bindings.DB = Object.assign({}, f.db, { dialect: 'mariadb' });
    try {
      assert.equal((await practice('person')).status, 404);
    } finally {
      bindings.DB = f.db;
    }
    assert.equal(
      (await practice('person', url + '?documentId=example')).status,
      403,
    );
    assert.equal(
      (await practice('person', url, { origin: 'https://other.example.test' }))
        .status,
      403,
    );
    assert.equal(
      (await practice('person', url, { 'x-hastabazaar-actor': 'owner' }))
        .status,
      403,
    );
    assert.equal(
      (
        await practice(
          'person',
          url.replace(previewOrigin, 'https://other.example.test'),
        )
      ).status,
      404,
    );
    sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='owner'");
    assert.equal((await practice('owner')).status, 403);
    const before = untouched();
    const properties = [
      'HASTABAZAAR_PRIVATE_MEDIA_KEYS',
      'HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS',
      'MEDIA',
    ] as const;
    const saved = Object.getOwnPropertyDescriptors(bindings);
    let accessed = 0;
    try {
      for (const name of properties)
        Object.defineProperty(bindings, name, {
          configurable: true,
          get() {
            accessed++;
            throw Error('not a practice input');
          },
        });
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await practice('person');
        assert.equal(response.status, 200);
        assert.equal(
          response.headers.get('cache-control'),
          'private, no-store',
        );
        assert.deepEqual(await response.json(), { practicePassed: true });
      }
    } finally {
      for (const name of properties)
        Object.defineProperty(bindings, name, saved[name]!);
    }
    assert.equal(accessed, 0);
    assert.equal(untouched(), before);
    const state = await f.info();
    assert.equal(state.enabled, false);
    assert.equal(state.setup.verified, false);
    assert.equal(state.setup.lastPassedAt, null);
    assert.equal(state.history.length, 0);
  } finally {
    delete f.bindings.NODE_ENV;
    f.dispose();
  }
});

void test('one active Super Admin can protect nine separate older files across the normal password rate limit', async (t) => {
  const f = await proofFixture();
  try {
    const { db, sqlite, files, source, calls } = f;
    sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='owner'");
    await f.control('on');
    const ids = [f.documentId];
    const insert = sqlite.prepare(
      "INSERT INTO seller_documents VALUES (?,'shop',?,'sample.pdf','application/pdf',?,'pan_certificate',?,'verified')",
    );
    for (let index = 1; index < 9; index++) {
      const id = crypto.randomUUID();
      const original = 'private/seller-documents/shop/' + id;
      insert.run(id, original, source.length, Date.now());
      files.set(original, { bytes: Buffer.from(source), customMetadata: {} });
      ids.push(id);
    }
    const rows = () =>
      sqlite.prepare('SELECT * FROM seller_documents ORDER BY id').all();
    const before = rows();
    // Advance both clocks together. Keep the route's real per-account limit.
    const now = Date.now;
    let elapsed = 0;
    t.mock.method(Date, 'now', () => now() + elapsed);
    sqlite.function('strftime', { varargs: true }, (...args) =>
      String(args[0]) === '%s'
        ? String(Math.floor(Date.now() / 1000))
        : new Date(Date.now()).toISOString().slice(17, 23),
    );
    await f.run('person', 'check');
    for (const [index, id] of ids.entries()) {
      const request = await f.command('protect', id);
      assert.equal((await f.submit('person', request)).status, 200);
      assert.equal(await activeProof(db, id), null);
      const approval = await f.command('approve', id);
      assert.notEqual(approval.requestId, request.requestId);
      if (index === 4) {
        assert.equal((await f.submit('person', approval)).status, 429);
        assert.equal(await activeProof(db, id), null);
        elapsed = 10 * 60 * 1000 + 1;
      }
      assert.equal((await f.submit('person', approval)).status, 200);
      const active = await activeProof(db, id);
      assert.equal(active?.proposal, approval.proposal);
      const original = 'private/seller-documents/shop/' + id;
      const copy = copyKey(original, active!.copy);
      assert.deepEqual(files.get(original)!.bytes, source);
      assert.equal(files.get(copy)!.bytes.includes(source), false);
      assert.deepEqual(
        Buffer.from(await (await f.open('seller', id)).arrayBuffer()),
        source,
      );
      assert.equal(calls.gets.at(-1), copy);
    }
    assert.deepEqual(rows(), before);
    assert.equal(files.size, 18);
    assert.deepEqual(await proofRecordSummary(db), {
      total: 9,
      older: 0,
      protected: 9,
      review: 0,
      retainedPlain: 9,
      pending: 0,
    });
    const events = sqlite
      .prepare(`SELECT actor_id,request_id,action FROM audit_logs
      WHERE action IN ('proof.prepared.saved','proof.activated.saved')`)
      .all();
    assert.equal(events.length, 18);
    assert.equal(new Set(events.map((row) => row.request_id)).size, 18);
    assert.ok(events.every((row) => row.actor_id === 'person'));
  } finally {
    f.dispose();
  }
});

void test('the same Super Admin can rotate keys and recover a previous or original file through separate approvals', async () => {
  const f = await proofFixture();
  try {
    const { db, sqlite, documentId, original, files } = f;
    sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='owner'");
    await f.control('on');
    const copy = async (action: string) => {
      const before = await activeProof(db, documentId);
      await f.run('person', action);
      assert.deepEqual(await activeProof(db, documentId), before);
      const pending = (await f.info()).rows[0].pending;
      assert.equal(pending?.mode, action);
      assert.equal(pending?.own, true);
      assert.equal(pending?.stale, false);
      await f.run('person', 'approve');
      const active = await activeProof(db, documentId);
      assert.equal(active?.previous, before?.copy ?? null);
      return copyKey(original, active!.copy);
    };
    const first = await copy('protect');
    const retained = Buffer.from(files.get(first)!.bytes);
    f.setKeys(makeKey('new'), f.first);
    const second = await copy('protect');
    assert.equal(files.get(second)!.customMetadata.hbproofkey, 'new');
    files.get(second)!.bytes[14] ^= 1;
    assert.equal((await f.open('seller')).status, 503);
    await copy('recoverPrevious');
    assert.equal((await f.open('seller')).status, 200);
    await copy('recoverOriginal');
    assert.deepEqual(files.get(first)!.bytes, retained);
    assert.deepEqual(files.get(original)!.bytes, f.source);
    assert.equal(files.size, 5);
    await f.control('off');
    assert.deepEqual(
      Buffer.from(await (await f.open('seller')).arrayBuffer()),
      f.source,
    );
  } finally {
    f.dispose();
  }
});

void test('even with another Super Admin available, self-approval requires a fresh password, explicit consent and a separate, retry-safe request', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    await f.run('person', 'approve', 409);
    const request = await f.run('person', 'protect');
    const approval = await f.command('approve');
    const reads = f.calls.gets.length;
    for (const [changes, status] of [
      [{ password: 'incorrect' }, 422],
      [{ confirmed: false }, 409],
      [{ requestId: request.requestId }, 409],
      [{ proposal: crypto.randomUUID() }, 409],
      [{ actor: 'owner' }, 409],
    ] as const)
      assert.equal(
        (await f.submit('person', { ...approval, ...changes })).status,
        status,
      );
    assert.equal(f.calls.gets.length, reads);
    assert.equal(f.files.size, 1);
    assert.equal((await f.submit('person', approval)).status, 200);
    assert.equal((await f.submit('person', approval)).status, 200);
    assert.equal(
      (
        await f.submit('person', {
          ...approval,
          requestId: crypto.randomUUID(),
        })
      ).status,
      409,
    );
    assert.equal(f.files.size, 2);
    assert.equal((await f.info()).rows[0].pending, null);
  } finally {
    f.dispose();
  }
});

void test('recovery drill, two-person protection, rotation and explicit recovery retain every original and use the selected copy on both authorized routes', async () => {
  const f = await proofFixture();
  try {
    const {
      db,
      bindings,
      original,
      documentId: id,
      files,
      source,
      calls,
      run,
    } = f;
    const current = async () =>
      copyKey(original, (await activeProof(db, id))!.copy);
    const read = () =>
      getCurrentSellerProof(
        db,
        id,
        bindings,
        bindings.MEDIA!,
        original,
        'application/pdf',
      );
    assert.equal((await f.info()).enabled, false);
    await run('person', 'protect', 409);
    await f.control('on');
    await run('person', 'check');
    assert.deepEqual(calls.gets, []);
    const request = await run('person', 'protect');
    assert.equal((await f.submit('person', request)).status, 200);
    assert.equal(files.size, 1);
    const approval = await run('owner', 'approve');
    assert.equal((await f.submit('owner', approval)).status, 200);
    assert.equal(files.size, 2);
    const first = await current();
    assert.equal(files.get(first)!.bytes.includes(source), false);
    assert.deepEqual((await read())!.customMetadata, {
      submittedPayout: 'synthetic-payout-details',
    });
    assert.equal((await f.info()).older, 0);
    for (const viewer of ['seller', 'owner'] as const) {
      const res = await f.open(viewer);
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), source);
      assert.equal(calls.gets.at(-1), first);
    }
    assert.equal((await f.open('outsider')).status, 404);
    const second = makeKey('new');
    f.setKeys(second, f.first);
    await run('person', 'protect');
    await run('owner', 'approve');
    const next = await current();
    assert.equal(files.get(next)!.customMetadata.hbproofkey, 'new');
    files.get(next)!.bytes[14] ^= 1;
    await assert.rejects(read);
    assert.equal((await f.open('seller')).status, 503);
    assert.equal((await f.open('owner')).status, 500);
    await run('person', 'recoverPrevious');
    await run('owner', 'approve');
    await run('person', 'recoverOriginal');
    await run('owner', 'approve');
    assert.equal(files.size, 5);
    assert.deepEqual(files.get(original)!.bytes, source);
    assert.equal(
      f.sqlite.prepare('SELECT object_key FROM seller_documents').get()!
        .object_key,
      original,
    );
    await f.control('off');
    delete bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS;
    assert.equal((await f.open('seller')).status, 200);
    delete bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS;
    await assert.rejects(read);
    assert.equal(calls.gets.at(-1), await current());
    const records = await db
      .prepare(`SELECT id,action,subject_type AS subjectType,subject_id AS subjectId,actor_id AS actorId,request_id AS requestId,
       command_result_json AS result,next_json AS metadata,created_at AS observedAt,command_key AS commandKey,command_digest AS commandDigest
       FROM audit_logs WHERE action LIKE 'proof.%' AND command_key IS NOT NULL`)
      .all<NativeReceiptRow>();
    assert.equal(records.results.length, 9);
    for (const row of records.results)
      assert.equal(
        (await validateNativeReceipt(db, row, 'test', 'fixture-only'))?.formId,
        'system.proof-maintenance',
      );
    const saved = JSON.stringify([
      await f.info(),
      f.sqlite.prepare('SELECT * FROM audit_logs').all(),
    ]);
    for (const value of [
      f.first.key,
      second.key,
      f.password,
      source.toString(),
      original,
      'fake-private-name.pdf',
      'synthetic-payout-details',
    ])
      assert.ok(!saved.includes(value));
  } finally {
    f.dispose();
  }
});

void test('no direct, cross-site, stale or unconfirmed changes. Wrong passwords and mismatched restored keys never touch the bucket', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    const body = await f.command('protect');
    assert.equal(
      (
        await f.submit('person', body, {
          'content-type': 'application/json-extra',
        })
      ).status,
      415,
    );
    assert.equal(
      (await f.submit('person', body, { origin: 'https://other.example.test' }))
        .status,
      403,
    );
    assert.equal(
      (await f.submit('person', body, { 'x-hastabazaar-actor': 'owner' }))
        .status,
      403,
    );
    assert.equal(
      (await f.submit('person', { ...body, password: 'incorrect' })).status,
      422,
    );
    assert.equal(
      (await f.submit('person', { ...body, confirmed: false })).status,
      409,
    );
    assert.equal(
      (await f.submit('person', { ...body, target: 'other' })).status,
      409,
    );
    assert.equal(
      (await f.submit('person', { ...body, documentId: crypto.randomUUID() }))
        .status,
      409,
    );
    f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS = JSON.stringify({
      active: 'old',
      keys: [makeKey('old')],
    });
    await f.run('person', 'check', 409);
    delete f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS;
    await f.run('person', 'protect', 409);
    assert.equal(f.calls.gets.length, 0);
    f.setKeys(f.first);
    await f.run('owner', 'protect');
    const approval = await f.command('approve');
    assert.equal(
      (await f.submit('owner', { ...approval, confirmed: false })).status,
      409,
    );
    f.setKeys(makeKey('old'));
    await f.run('person', 'approve', 409);
    assert.equal(f.files.size, 1);
    await f.run('owner', 'cancel');
    assert.equal((await f.submit('person', body)).status, 409);
    f.sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='owner'");
    await f.run('owner', 'protect', 403);
    await assert.rejects(f.info('owner'));
  } finally {
    f.dispose();
  }
});

void test('changed original, expired approval, damaged candidate and a scheduled pause all leave the prior reader unchanged', async () => {
  const f = await proofFixture();
  try {
    const { run, files, original, source, db, documentId } = f;
    await f.control('on');
    await run('person', 'protect');
    files.get(original)!.bytes[0] ^= 1;
    await run('owner', 'approve', 409);
    files.get(original)!.bytes = Buffer.from(source);
    f.sqlite.exec(
      "UPDATE audit_logs SET created_at=1 WHERE action IN ('proof.prepared.saved','proof.prepared')",
    );
    assert.equal((await f.info()).rows[0].pending?.stale, true);
    await run('person', 'approve', 409);
    await run('owner', 'approve', 409);
    await run('person', 'cancel');
    await run('person', 'protect');
    f.calls.afterPut = async (key) => {
      files.get(key)!.bytes[0] ^= 1;
    };
    await run('owner', 'approve', 409);
    assert.equal(await activeProof(db, documentId), null);
    assert.equal(files.size, 2);
    const stale = await f.command('approve');
    const cutoff = Date.now() + 5 * 60 * 1000;
    await f.control('off', cutoff);
    assert.equal((await f.submit('owner', stale)).status, 409);
    await run('person', 'cancel');
    await run('person', 'protect');
    // Move only the in-memory transaction clock forward through the scheduled pause.
    let clock = Date.now();
    f.sqlite.function('strftime', { varargs: true }, (...args) =>
      String(args[0]) === '%s'
        ? String(Math.floor(clock / 1000))
        : new Date(clock).toISOString().slice(17, 23),
    );
    f.calls.afterPut = async () => {
      clock = cutoff + 1;
    };
    await run('owner', 'approve', 409);
    assert.equal(await activeProof(db, documentId), null);
    assert.equal(files.size, 3);
    assert.deepEqual(
      Buffer.from(await (await f.open('seller')).arrayBuffer()),
      source,
    );
    assert.deepEqual(files.get(original)!.bytes, source);
    assert.equal(
      (await readControl(db, 'proofMaintenance', null, clock)).enabled,
      false,
    );
  } finally {
    f.dispose();
  }
});

void test('concurrent cancellation, authorization loss and source replacement cannot switch readers during verification', async () => {
  const f = await proofFixture();
  try {
    const { run, calls, files, db, documentId, original } = f;
    await f.control('on');
    await run('person', 'protect');
    calls.afterPut = async () => {
      await run('person', 'cancel');
    };
    await run('owner', 'approve', 409);
    assert.equal(await activeProof(db, documentId), null);
    assert.equal((await f.info()).rows[0].pending, null);
    await run('person', 'protect');
    calls.afterPut = async () => {
      files.get(original)!.bytes[0] ^= 1;
    };
    await run('owner', 'approve', 409);
    assert.equal(await activeProof(db, documentId), null);
    files.get(original)!.bytes[0] ^= 1;
    calls.afterPut = async () => {
      f.sqlite.exec(
        "UPDATE user_sessions SET expires_at=1 WHERE user_id='owner'",
      );
    };
    await run('owner', 'approve', 409);
    assert.equal(await activeProof(db, documentId), null);
    assert.equal(files.size, 4);
    assert.deepEqual(
      Buffer.from(await (await f.open('seller')).arrayBuffer()),
      f.source,
    );
  } finally {
    f.dispose();
  }
});

void test('a changed request, damaged active receipt or mid-copy loss of the requester’s role blocks a self-approved rotation', async () => {
  const f = await proofFixture();
  try {
    const { db, sqlite, run, calls, documentId } = f;
    await f.control('on');
    await run('person', 'protect');
    await run('owner', 'approve');
    const active = await activeProof(db, documentId);
    assert.ok(active);
    await run('person', 'protect');
    const approval = await f.command('approve');
    const changeSource = sqlite.prepare(
      "UPDATE audit_logs SET next_json=json_set(next_json,'$.mode',?) WHERE id=?",
    );
    const reads = calls.gets.length;
    changeSource.run('recoverOriginal', approval.proposal);
    assert.equal((await f.info()).rows[0].pending?.stale, true);
    assert.equal((await f.submit('person', approval)).status, 409);
    assert.equal(calls.gets.length, reads);
    changeSource.run('protect', approval.proposal);
    calls.afterPut = async () => {
      sqlite.exec(
        "UPDATE audit_logs SET action='simulation.missing' WHERE action='proof.activated'",
      );
    };
    assert.equal((await f.submit('person', approval)).status, 409);
    assert.equal((await f.open('seller')).status, 503);
    sqlite.exec(
      "UPDATE audit_logs SET action='proof.activated' WHERE action='simulation.missing'",
    );
    assert.deepEqual(await activeProof(db, documentId), active);
    calls.afterPut = async () => {
      sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='person'");
    };
    assert.equal((await f.submit('person', approval)).status, 409);
    assert.equal((await f.submit('person', approval)).status, 403);
    assert.equal((await f.submit('owner', approval)).status, 409);
    assert.equal((await f.info('owner')).rows[0].pending?.stale, true);
    assert.deepEqual(await activeProof(db, documentId), active);
    assert.equal((await f.open('seller')).status, 200);
  } finally {
    f.dispose();
  }
});

void test('the selected copy must still match its activation when an authorized read completes', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    await f.run('person', 'protect');
    await f.run('person', 'approve');
    f.calls.afterGet = async () => {
      f.sqlite
        .prepare(
          "UPDATE audit_logs SET next_json=json_set(next_json,'$.copy',?) WHERE action='proof.activated.saved'",
        )
        .run(crypto.randomUUID());
    };
    assert.equal((await f.open('seller')).status, 503);
    assert.equal(f.calls.gets.at(-1)?.includes('copy-'), true);
  } finally {
    f.dispose();
  }
});

void test('a partial restore cannot quietly use an older document and an inventory requires a saved access event', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    await f.run('person', 'protect');
    await f.run('owner', 'approve');
    assert.equal((await f.open('seller')).status, 200);
    const reads = f.calls.gets.length;
    f.sqlite.exec(
      "UPDATE audit_logs SET action='simulation.missing' WHERE action='proof.activated.saved'",
    );
    assert.equal((await f.open('seller')).status, 503);
    assert.equal((await f.open('owner')).status, 500);
    assert.equal(f.calls.gets.length, reads);
    f.sqlite.exec(
      "UPDATE audit_logs SET action='proof.activated.saved' WHERE action='simulation.missing'",
    );
    assert.equal((await f.open('seller')).status, 200);
    f.sqlite.exec(
      "CREATE TRIGGER no_inventory BEFORE INSERT ON audit_logs WHEN NEW.action='proof.inventory_viewed' BEGIN SELECT RAISE(ABORT,'unavailable'); END;",
    );
    await assert.rejects(f.info());
  } finally {
    f.dispose();
  }
});

void test('rotation of an already encrypted submission keeps the old key path and authenticates payout metadata on recovery', async () => {
  const f = await proofFixture();
  try {
    const { db, bindings, source, run, files } = f;
    const id = sellerProofId(bindings, crypto.randomUUID());
    const original = 'private/seller-documents/shop/' + id;
    await putSellerProof(
      bindings,
      bindings.MEDIA!,
      original,
      new Uint8Array(source).buffer,
      {
        httpMetadata: { contentType: 'application/pdf' },
        customMetadata: { submittedPayout: 'synthetic bank' },
      },
      true,
    );
    f.sqlite
      .prepare('UPDATE seller_documents SET id=?,object_key=?')
      .run(id, original);
    const retained = Buffer.from(files.get(original)!.bytes);
    const read = () =>
      getCurrentSellerProof(
        db,
        id,
        bindings,
        bindings.MEDIA!,
        original,
        'application/pdf',
      );
    assert.equal(
      (await read())?.customMetadata?.submittedPayout,
      'synthetic bank',
    );
    await f.control('on');
    const active = makeKey('rotated');
    f.setKeys(active, f.first);
    await run('person', 'protect');
    await run('owner', 'approve');
    assert.deepEqual(files.get(original)!.bytes, retained);
    const chosen = await activeProof(db, id);
    assert.ok(chosen);
    assert.equal(
      files.get(copyKey(original, chosen.copy))!.customMetadata.hbproofkey,
      'rotated',
    );
    await run('person', 'recoverOriginal');
    files.get(original)!.customMetadata.hbproofkey = 'rotated';
    await run('owner', 'approve', 409);
    assert.equal((await activeProof(db, id))?.copy, chosen.copy);
    assert.equal(
      (await read())?.customMetadata?.submittedPayout,
      'synthetic bank',
    );
    files.get(original)!.customMetadata.hbproofkey = 'old';
    await run('owner', 'approve');
    assert.notEqual((await activeProof(db, id))?.copy, chosen.copy);
    assert.equal(
      (await read())?.customMetadata?.submittedPayout,
      'synthetic bank',
    );
  } finally {
    f.dispose();
  }
});

void test('seller and staff access are checked again after retrieving an approved encrypted copy', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    await f.run('person', 'protect');
    await f.run('owner', 'approve');
    f.calls.afterGet = async () => {
      f.sqlite.exec("UPDATE seller_profiles SET user_id='changed-owner'");
    };
    assert.equal((await f.open('seller')).status, 403);
    f.calls.afterGet = async () => {
      f.sqlite.exec("UPDATE users SET status='disabled' WHERE id='owner'");
    };
    assert.equal((await f.open('owner')).status, 403);
  } finally {
    f.dispose();
  }
});

void test('setup checks storage, all restored entries and the last paired drill without file reads, even while paused', async () => {
  const f = await proofFixture();
  try {
    const { proofRecoveryReadiness } =
      await import('../lib/sellers/proof-maintenance');
    const { proofWriteStatus } = await import('../lib/sellers/proof-storage');
    const status = () => proofRecoveryReadiness(f.db, f.bindings);
    const records = () =>
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n;
    const previous = makeKey('previous');
    f.setKeys(f.first, previous);
    const before = records();
    assert.deepEqual(await status(), {
      ready: true,
      issue: null,
      retained: 1,
      verified: false,
      lastPassedAt: null,
    });
    assert.equal(records(), before);
    await f.control('on');
    const storage = f.bindings.MEDIA;
    f.bindings.MEDIA = undefined;
    assert.equal((await status()).issue, 'media');
    await f.run('person', 'check', 409);
    f.bindings.MEDIA = storage;
    f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS = '{';
    assert.equal((await status()).issue, 'backup');
    f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS = JSON.stringify({
      active: 'old',
      keys: [f.first, makeKey('previous')],
    });
    assert.equal((await status()).issue, 'mismatch');
    assert.equal((await f.info()).configured, false);
    await f.run('person', 'check', 409);
    f.setKeys(f.first, previous);
    await f.run('person', 'check');
    const good = await status();
    assert.ok(good.lastPassedAt);
    assert.equal(good.verified, true);
    await f.control('off');
    assert.deepEqual(await status(), good);
    f.setKeys(f.first, makeKey('previous'));
    assert.deepEqual(await status(), { ...good, verified: false });
    f.setKeys(previous, f.first);
    assert.equal((await status()).verified, false);
    f.setKeys(f.first, previous);
    f.sqlite.exec(
      "UPDATE audit_logs SET next_json='{\"count\":2}' WHERE action='proof.checked.saved'",
    );
    assert.deepEqual(await status(), { ...good, verified: false });
    f.sqlite.exec(
      "UPDATE audit_logs SET action='simulation.missing' WHERE action='proof.checked'",
    );
    assert.equal((await status()).lastPassedAt, null);
    f.bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS = undefined;
    assert.equal((await status()).issue, 'current');
    assert.equal(
      proofWriteStatus({
        ...f.bindings,
        HASTABAZAAR_RUNTIME_ENV: 'test',
        NODE_ENV: 'test',
      }),
      'blocked',
    );
    assert.deepEqual(f.calls.gets, []);
    assert.equal(f.files.size, 1);
  } finally {
    f.dispose();
  }
});

void test('incomplete request receipts and changed older keys prevent both the requester and another Super Admin from approving', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    const previous = makeKey('previous');
    f.setKeys(f.first, previous);
    const body = await f.run('person', 'protect');
    assert.equal(
      (
        await f.submit('person', {
          ...body,
          action: 'check',
          proposal: null,
          documentId: '',
        })
      ).status,
      409,
    );
    f.setKeys(f.first, makeKey('previous'));
    assert.equal((await f.info('owner')).rows[0].pending?.stale, true);
    await f.run('owner', 'approve', 409);
    await f.run('person', 'approve', 409);
    f.setKeys(f.first, previous);
    f.sqlite.exec(
      "UPDATE audit_logs SET action='simulation.missing' WHERE action='proof.prepared'",
    );
    assert.equal((await f.info('owner')).rows[0].pending?.stale, true);
    await f.run('owner', 'approve', 409);
    await f.run('person', 'approve', 409);
    await f.run('owner', 'cancel');
    assert.equal(f.files.size, 1);
  } finally {
    f.dispose();
  }
});

void test('matching incomplete rings cannot silently omit a key used by an earlier copy, and broken evidence never takes down the inventory', async () => {
  const f = await proofFixture();
  try {
    await f.control('on');
    await f.run('person', 'protect');
    await f.run('owner', 'approve');
    const next = makeKey('next');
    f.setKeys(next, f.first);
    await f.run('person', 'protect');
    await f.run('owner', 'approve');
    const active = await activeProof(f.db, f.documentId);
    assert.ok(
      (await f.info()).history.some(
        (row) => row.document === f.documentId.slice(-12),
      ),
    );
    f.setKeys(next);
    await f.run('person', 'protect', 409);
    await f.run('owner', 'recoverOriginal', 409);
    assert.deepEqual(await activeProof(f.db, f.documentId), active);
    assert.equal(f.files.size, 3);
    assert.equal((await f.open('seller')).status, 200);
    f.sqlite
      .prepare(
        "UPDATE audit_logs SET actor_id='person' WHERE action='proof.activated.saved' AND id=?",
      )
      .run(active!.id);
    assert.equal((await f.info()).rows[0].valid, false);
    assert.equal((await f.open('seller')).status, 503);
    assert.equal((await f.open('owner')).status, 500);
    assert.deepEqual(f.files.get(f.original)!.bytes, f.source);
  } finally {
    f.dispose();
  }
});

void test('a mismatched legacy storage response cannot be opened as the requested document', async () => {
  const f = await proofFixture();
  try {
    const bucket = f.bindings.MEDIA!;
    const read = bucket.get.bind(bucket);
    Object.assign(bucket, {
      get: async (key: string) => ({
        ...(await read(key)),
        key: 'private/seller-documents/shop/other',
      }),
    });
    assert.equal((await f.open('seller')).status, 503);
    assert.equal((await f.open('owner')).status, 500);
  } finally {
    f.dispose();
  }
});
