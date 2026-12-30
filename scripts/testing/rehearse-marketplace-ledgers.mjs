// Explicit opt-in only. Accept no database connection or path.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.argv.length !== 2)
  throw new Error('The offline ledger rehearsal takes no arguments.');
const result = spawnSync(
  process.execPath,
  [
    '--import',
    './scripts/testing/legacy-d1-fixture-migrations.mjs',
    '--import',
    'tsx',
    '--test',
    '--test-concurrency=1',
    'tests/marketplace-ledgers.test.ts',
    'tests/review-rewards-native.test.ts',
  ],
  {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'test',
      HB_REVIEW_MARIA_FIXTURE: '1',
    },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
