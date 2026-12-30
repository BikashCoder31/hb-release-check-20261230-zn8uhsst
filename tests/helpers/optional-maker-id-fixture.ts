import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

// Older test fixtures omit owner-applied updates on purpose. Never accept a file-backed database.
export function applyOptionalMakerId(sqlite: DatabaseSync) {
  assert.ok(sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''), 'An isolated memory fixture is required.');
  const column = sqlite.prepare("PRAGMA table_info('managed_maker_application_details')").all().find(row => row.name === 'identity_document_id');
  assert.ok(column);
  if (column.notnull) {
    const sql = readFileSync(new URL('../../drizzle/0183_optional_maker_id_document.sql', import.meta.url), 'utf8');
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.exec(sql);
      assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  assert.ok(sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='managed_maker_number_review_authority'").get());
}
