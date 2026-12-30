// Run both repository test lists without accepting a database or provider target.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const flags = new Set(process.argv.slice(2));
for (const flag of flags)
  if (flag !== '--preview' && flag !== '--ledgers')
    throw new Error(
      'Use --preview for the checked local preview or --ledgers for disposable MariaDB.',
    );

const chrome = process.env.CHROME_PATH || chromium.executablePath();
if (!existsSync(chrome))
  throw new Error('Set CHROME_PATH to your installed Chromium executable.');

function run(args, env) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  if (result.error) throw result.error;
  return result.status === 0;
}

// Keep the launcher's checks on the original environment. Never start a server.
if (
  flags.has('--preview') &&
  !run(['--import', 'tsx', 'scripts/start-local.mjs', '--check'], process.env)
)
  process.exit(1);

const env = { CHROME_PATH: chrome };
for (const name of [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'TMPDIR',
  'TMP',
  'TEMP',
  'SystemRoot',
  'USERPROFILE',
  'LOCALAPPDATA',
  'COMSPEC',
  'PATHEXT',
])
  if (process.env[name]) env[name] = process.env[name];

const files = readdirSync(join(root, 'tests'), { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => 'tests/' + entry.name)
  .sort();
const screenshots = mkdtempSync(join(tmpdir(), 'hb-local-summary-'));
console.log('Fictional dashboard screens saved under', screenshots);
// Give Chromium's PDF renderer a worker to itself. Run every file once
// and keep the original test deadlines and the outcome of every batch.
const javascript = files.filter((file) => file.endsWith('.test.mjs'));
const printing = [];
const other = [];
for (const file of files) {
  if (!file.endsWith('.test.ts')) continue;
  const pdf = /\.pdf\s*\(/.test(readFileSync(join(root, file), 'utf8'));
  (pdf ? printing : other).push(file);
}
let failed = false;
for (const { extension, tests, workers } of [
  { extension: 'mjs', tests: javascript, workers: 4 },
  { extension: 'ts', tests: printing, workers: 1 },
  { extension: 'ts', tests: other, workers: 4 },
]) {
  if (!tests.length) throw new Error('Missing test list for ' + extension);
  console.log(
    'Running',
    tests.length,
    extension,
    'test files with',
    workers,
    'worker(s)',
  );
  // The release inventory reads every migration. Only the TypeScript fixtures
  // use the historical D1 bootstrap list and opt in to later SQL by exact path.
  const preload =
    extension === 'ts'
      ? ['--import', './scripts/testing/legacy-d1-fixture-migrations.mjs']
      : [];
  const ok = run(
    [
      ...preload,
      '--import',
      'tsx',
      '--test',
      '--test-concurrency=' + workers,
      ...tests,
    ],
    {
      ...env,
      MARKETPLACE_SUMMARY_SCREENSHOTS: screenshots,
      HASTABAZAAR_T33_NATIVE_FIXTURE: '1',
      ...(flags.has('--preview') && {
        FORM_CATALOG_BROWSER_ORIGIN: 'http://localhost:3018',
      }),
      ...(flags.has('--ledgers') && { HB_REVIEW_MARIA_FIXTURE: '1' }),
    },
  );
  if (!ok) failed = true;
}
if (failed) process.exitCode = 1;
