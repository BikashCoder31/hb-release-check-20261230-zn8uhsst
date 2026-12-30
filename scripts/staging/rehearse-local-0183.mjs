// Explicit diagnostic only. Never open the saved D1 database for writing.
// The only migration destination is a private in-memory SQLite connection.
import { createHash } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertLocalNodeVersion,
  createLocalProcessEnvironment,
  inspectLocalFeatureSchema,
  readLocalCheckout,
  verifyLocalEnvironmentFiles,
} from '../start-local.mjs';
import {
  assertDisposableStagingContext,
  readAndVerifyStagingMarker,
  resolveDisposableStagingPaths,
} from './guards.mjs';
import { locateLocalD1Database } from './local-d1.mjs';
import { inspectFormPreviewReadiness } from './form-preview-readiness.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ledger = '_hastabazaar_local_migrations';
const expected = [
  '0181_single_super_admin_reviews.sql',
  '0182_optional_maker_pan.sql',
  '0183_optional_maker_id_document.sql',
];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function reviewedFiles(source) {
  const files = (await readdir(join(project, 'drizzle')))
    .filter((file) => /^\d{4}_.+\.sql$/.test(file))
    .sort();
  const recorded = source
    .prepare('SELECT name FROM ' + ledger + ' ORDER BY name')
    .all()
    .map((row) => row.name);
  check(
    JSON.stringify([...recorded, ...expected]) === JSON.stringify(files),
    'This rehearsal only covers a complete 0180 database and the three reviewed changes.',
  );
  const { ownerAppliedMigrations } = JSON.parse(
    await readFile(
      join(project, 'deployment/babal/release-manifest.json'),
      'utf8',
    ),
  );
  return Promise.all(
    expected.map(async (name) => {
      const path = 'drizzle/' + name;
      const entry = ownerAppliedMigrations.find(
        (item) => item.d1?.path === path,
      );
      const sql = await readFile(join(project, path), 'utf8');
      check(
        entry?.requiresWriterPause &&
          createHash('sha256').update(sql).digest('hex') === entry.d1.sha256,
        'Reviewed SQL does not match the release manifest.',
      );
      return { name, sql };
    }),
  );
}

function verifyIntegrity(db) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  check(
    rows.length === 1 && rows[0].integrity_check === 'ok',
    'Database integrity check failed.',
  );
  check(
    !db.prepare('PRAGMA foreign_key_check').get(),
    'A saved reference is invalid.',
  );
}

const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
// Include internal metadata, the original migration ledger and implicit row IDs.
// Store only digests and counts. Never return saved answers or identity data.
export function snapshotRecords(db, added = []) {
  const tables = db
    .prepare(
      "SELECT name, wr FROM pragma_table_list WHERE schema='main' AND type='table' AND name <> 'sqlite_schema' ORDER BY name",
    )
    .all();
  return tables.map(({ name, wr }) => {
    const columns = db
      .prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid')
      .all(name)
      .map((row) => row.name);
    const fields = columns.map(quote);
    if (!wr) {
      const id = ['_rowid_', 'rowid', 'oid'].find(
        (alias) => !columns.some((column) => column.toLowerCase() === alias),
      );
      check(id, 'Cannot verify implicit row IDs.');
      fields.unshift(id);
    }
    const args = name === ledger ? added : [];
    const where = args.length
      ? ' WHERE name NOT IN (' + args.map(() => '?').join(',') + ')'
      : '';
    const values = fields.flatMap((field) => [
      'typeof(' + field + ')',
      'CASE WHEN typeof(' +
        field +
        ") IN ('blob','text') THEN hex(" +
        field +
        ') ELSE ' +
        field +
        ' END',
    ]);
    const statement = db.prepare(
      'SELECT ' +
        values.join(',') +
        ' FROM ' +
        quote(name) +
        where +
        ' ORDER BY ' +
        (wr ? fields.join(',') : fields[0]),
    );
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    const hash = createHash('sha256').update(JSON.stringify(columns));
    let count = 0;
    for (const row of statement.iterate(...args)) {
      hash.update(
        JSON.stringify(row, (_, value) =>
          typeof value === 'bigint' ? value.toString() : value,
        ),
      );
      count++;
    }
    return { name, count, digest: hash.digest('hex') };
  });
}

export function verifyRecords(snapshot, db, added = []) {
  const after = snapshotRecords(db, added);
  check(
    JSON.stringify(after) === JSON.stringify(snapshot),
    'Saved rows, columns or row IDs changed. Stop and review the copy.',
  );
  if (added.length) {
    const result = db
      .prepare(
        'SELECT COUNT(*) AS n FROM ' +
          ledger +
          ' WHERE name IN (' +
          added.map(() => '?').join(',') +
          ')',
      )
      .get(...added);
    check(result.n === added.length, 'Unexpected migration history.');
  }
}

export async function rehearse(source, environment) {
  const copy = new DatabaseSync(':memory:');
  try {
    check(
      typeof source.serialize === 'function' &&
        typeof copy.deserialize === 'function',
      'Use a local Node version with SQLite snapshot support.',
    );
    source.exec('BEGIN');
    try {
      const files = await reviewedFiles(source);
      verifyIntegrity(source);
      const before = inspectFormPreviewReadiness(source, environment);
      const records = snapshotRecords(source);
      const bytes = source.serialize();
      // A serialized snapshot already contains committed WAL pages. SQLite's
      // in-memory reader cannot open a separate WAL. Use rollback journalling
      // on the detached byte array only, then compare it to the open snapshot.
      if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1;
      copy.deserialize(bytes);
      check(
        copy.location() === null,
        'Rehearsal destination must be in memory.',
      );
      copy.exec('PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON');
      verifyRecords(records, copy);
      const added = [];
      for (const { name, sql } of files) {
        if (name === expected[0]) copy.exec('PRAGMA foreign_keys=OFF');
        copy.exec('BEGIN IMMEDIATE');
        try {
          copy.exec(sql);
          copy
            .prepare(
              'INSERT INTO ' + ledger + ' (name,applied_at) VALUES (?,?)',
            )
            .run(name, Date.now());
          added.push(name);
          verifyIntegrity(copy);
          verifyRecords(records, copy, added);
          copy.exec('COMMIT');
        } catch (error) {
          if (copy.isTransaction) copy.exec('ROLLBACK');
          throw new Error(
            'Copy rejected at ' + name + '. ' + (error.errstr ?? error.message),
          );
        } finally {
          copy.exec('PRAGMA foreign_keys=ON');
        }
      }
      verifyIntegrity(copy);
      verifyRecords(records, copy, added);
      check(
        copy.prepare('PRAGMA foreign_keys').get().foreign_keys === 1,
        'Reference checks must be on.',
      );
      const after = inspectFormPreviewReadiness(copy, environment);
      check(
        after.ready && inspectLocalFeatureSchema(copy).ready,
        'The copy still has readiness errors.',
      );
      return {
        savedFormsReady: before.readyForms,
        blockedSystemForms: before.blockedFixedForms,
        missingForms: before.missingForms.length,
        invalidForms: before.invalidForms.length,
        appliedInMemory: added,
        verifiedTables: records.length,
        unchangedRows: records.reduce((sum, row) => sum + row.count, 0),
        copyFormsReady: after.readyForms,
        required: after.requiredForms,
        signInReady: true,
        integrityAndReferences: 'passed',
        savedDatabaseModified: false,
      };
    } finally {
      source.exec('ROLLBACK');
    }
  } finally {
    copy.close();
  }
}

async function main() {
  check(process.argv.length === 2, 'This read-only check takes no arguments.');
  assertLocalNodeVersion(process.versions.node);
  const env = createLocalProcessEnvironment(process.env);
  check(
    !env.HASTABAZAAR_PREVIEW_COPY && !env.HASTABAZAAR_STAGING_ROOT,
    'This check only examines the default local database.',
  );
  await readLocalCheckout(project, process.cwd(), env);
  await verifyLocalEnvironmentFiles(project);
  assertDisposableStagingContext(env);
  const paths = resolveDisposableStagingPaths(project, env);
  await readAndVerifyStagingMarker(paths);
  const path = await locateLocalD1Database(paths);
  for (const target of [paths.root, paths.marker, paths.state, path]) {
    check(
      (await realpath(target)) === target,
      'Local files must not redirect to another copy.',
    );
  }
  const source = new DatabaseSync(path, { readOnly: true });
  try {
    console.log(JSON.stringify(await rehearse(source, env), null, 2));
  } finally {
    source.close();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    await main();
  } catch (error) {
    console.error(
      'Rehearsal stopped. No saved data was changed.',
      error.message,
    );
    process.exitCode = 1;
  }
}
