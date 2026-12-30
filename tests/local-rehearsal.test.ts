import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { describeReadinessStop } from '../scripts/start-local.mjs';
import {
  rehearse,
  snapshotRecords,
  verifyRecords,
} from '../scripts/staging/rehearse-local-0183.mjs';

void test('a shared schema stop is distinct from missing publications and sign-in problems', () => {
  const stopped = {
    readyForms: 91,
    requiredForms: 107,
    missingForms: [],
    invalidForms: [],
    fixedSchema: { ready: false, missing: Array(8), changed: Array(42) },
    blockedFixedForms: Array(16),
    errors: ['Missing sign-in table: test'],
  };
  const message = describeReadinessStop(stopped);
  assert.match(message, /91\/107 forms ready/);
  assert.match(message, /Missing forms: 0. Invalid forms: 0/);
  assert.match(message, /16 built-in forms share a failed database check/);
  assert.match(
    message,
    /Missing database objects: 8. Different definitions: 42/,
  );
  assert.match(message, /Missing sign-in table: test/);
  assert.doesNotMatch(
    describeReadinessStop({
      ...stopped,
      fixedSchema: undefined,
      missingForms: ['form'],
    }),
    /built-in/,
  );
});

void test('rehearsal catches silent edits, rowid changes and hidden extra data, even with matching counts', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE t(value);
      INSERT INTO t VALUES (9223372036854775807),(X'0040'),(NULL),('42'),(1.25),(CAST(X'000102' AS TEXT));
      CREATE TABLE meta(name TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
      INSERT INTO meta VALUES ('test','private-value');
      CREATE TABLE _hastabazaar_local_migrations(name TEXT PRIMARY KEY, applied_at INTEGER);
      INSERT INTO _hastabazaar_local_migrations VALUES('old',5)`);
    const before = snapshotRecords(db);
    assert.doesNotMatch(JSON.stringify(before), /private-value/);
    for (const query of [
      'UPDATE t SET rowid=77 WHERE rowid=4',
      'UPDATE t SET value=42 WHERE rowid=4',
      'UPDATE t SET value=9223372036854775806 WHERE rowid=1',
      "UPDATE t SET value=X'0050' WHERE rowid=2",
      "UPDATE t SET value=CAST(X'000103' AS TEXT) WHERE rowid=6",
      "UPDATE meta SET value='different'",
      'CREATE TABLE surprise(id TEXT)',
      'UPDATE _hastabazaar_local_migrations SET applied_at=6',
      "INSERT INTO _hastabazaar_local_migrations VALUES('other',7)",
    ]) {
      db.exec('SAVEPOINT change');
      db.exec(query);
      assert.throws(() => verifyRecords(before, db), /Saved rows/);
      db.exec('ROLLBACK TO change; RELEASE change');
    }
    assert.throws(
      () => verifyRecords(before, db, ['new']),
      /migration history/,
    );
    db.exec("INSERT INTO _hastabazaar_local_migrations VALUES('new',7)");
    verifyRecords(before, db, ['new']);
  } finally {
    db.close();
  }
});

void test('rehearsal refuses an unrelated migration history and leaves the source untouched', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      "CREATE TABLE _hastabazaar_local_migrations(name TEXT PRIMARY KEY, applied_at INTEGER); INSERT INTO _hastabazaar_local_migrations VALUES ('unknown',5)",
    );
    const before = snapshotRecords(db);
    await assert.rejects(
      rehearse(db, {}),
      /complete 0180 database|snapshot support/,
    );
    verifyRecords(before, db);
    db.exec('BEGIN; ROLLBACK');
  } finally {
    db.close();
  }
});
