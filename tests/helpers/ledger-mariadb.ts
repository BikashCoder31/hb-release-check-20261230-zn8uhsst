// Private synthetic MariaDB only. No host SQL socket, TCP port, host mount,
// database URL, saved application settings or credentials are accepted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { format } from 'mysql2';
import { translateSqliteSql } from '../../lib/runtime/node-bindings';

export const readSource = (path: string) =>
  readFile(new URL('../../' + path, import.meta.url), 'utf8');
export const digest = (data: string) =>
  createHash('sha256').update(data).digest('hex');
type Sql = (text: string, headers?: boolean, preserveComments?: boolean) => string;

// This adapter is for fixed synthetic queries only. Each batch gets one
// socket connection, so an error before COMMIT rolls back that whole batch.
export function adapter(sql: Sql) {
  class Statement {
    constructor(
      readonly source: string,
      readonly args: (string | number | null)[] = [],
    ) {}
    bind(...args: (string | number | null)[]) {
      return new Statement(this.source, args);
    }
    text() {
      return format(translateSqliteSql(this.source), this.args);
    }
    async all() {
      const [head, ...rows] = sql(this.text() + ';', true).split('\n');
      const columns = head.split('\t');
      return {
        results: rows.map((row) =>
          Object.fromEntries(
            row
              .split('\t')
              .map((value, index) => [
                columns[index],
                value === 'NULL'
                  ? null
                  : /^-?[0-9]+$/.test(value)
                    ? Number(value)
                    : value.replace(/\\([nt\\])/g, (_token, key) =>
                        key === 'n' ? '\n' : key === 't' ? '\t' : '\\',
                      ),
              ]),
          ),
        ),
      };
    }
    async first() {
      return (await this.all()).results[0] ?? null;
    }
    async run() {
      sql(this.text() + ';');
    }
  }
  return {
    dialect: 'mariadb',
    prepare: (text: string) => new Statement(text),
    async batch(statements: Statement[]) {
      sql(
        'SET TRANSACTION ISOLATION LEVEL READ COMMITTED; START TRANSACTION;\n' +
          statements.map((row) => row.text() + ';').join('\n') +
          '\nCOMMIT;',
      );
    },
  } as unknown as D1Database;
}

export type NativeLedgerFixture = {
  sql: Sql;
  db: D1Database;
  dataDigest: () => string;
};

export async function withLedgerMaria(
  run: (fixture: NativeLedgerFixture) => Promise<void>,
) {
  const endpoint = execFileSync(
    'docker',
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { encoding: 'utf8' },
  ).trim();
  assert.ok(
    [
      'unix:///var/run/docker.sock',
      'unix://' + homedir() + '/.docker/run/docker.sock',
    ].includes(endpoint),
    'Use local Docker Desktop or /var/run/docker.sock.',
  );
  const docker = (args: string[], input = '') =>
    execFileSync('docker', ['--host', endpoint, ...args], {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 100000,
      maxBuffer: 32 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: homedir(), NODE_ENV: 'test' },
    }).replace(/\n$/, '');
  const image = docker([
    'image',
    'inspect',
    'mariadb:10.11.20',
    '--format',
    '{{.Id}}',
  ]);
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  const id = docker([
    'run',
    '--detach',
    '--name',
    'hb-ledgers-' + randomUUID(),
    '--pull=never',
    '--network=none',
    '--rm',
    '--tmpfs',
    '/var/lib/mysql',
    '--env',
    'MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=1',
    '--env',
    'MARIADB_DATABASE=fictional',
    image,
    '--skip-networking',
    '--character-set-server=utf8mb4',
    '--collation-server=utf8mb4_unicode_ci',
  ]);
  assert.match(id, /^[a-f0-9]{64}$/);
  try {
    assert.equal(
      docker([
        'inspect',
        '--format',
        '{{.HostConfig.NetworkMode}} {{.HostConfig.AutoRemove}} {{len .HostConfig.PortBindings}} {{len .HostConfig.Binds}} {{len .Mounts}} {{range $path, $_ := .HostConfig.Tmpfs}}{{$path}}{{end}}',
        id,
      ]),
      'none true 0 0 0 /var/lib/mysql',
    );
    const client = [
      'exec',
      '--interactive',
      id,
      'mariadb',
      '--no-defaults',
      '--protocol=socket',
      '--user=root',
      '--default-character-set=utf8mb4',
      '--batch',
    ];
    const sql: Sql = (input, headers = false, preserveComments = false) =>
      docker(
        [
          ...client,
          ...(preserveComments ? ['--comments'] : []),
          headers ? '--column-names' : '--skip-column-names',
          'fictional',
        ],
        "SET time_zone='+00:00';\n" + input + '\n',
      );
    for (let n = 0; n < 90; n++) {
      if (docker(['exec', id, 'cat', '/proc/1/comm']) === 'mariadbd') {
        try {
          if (sql('SELECT 1;') === '1') break;
        } catch {
          /* final server starting */
        }
      }
      await delay(500);
    }
    assert.match(
      sql(
        'SELECT VERSION(),@@skip_networking,@@foreign_key_checks,@@check_constraint_checks;',
      ),
      /^10\.11\.20-MariaDB[^\t]*\t1\t1\t1$/,
    );
    // Complete, hex-safe, ordered row images for all tables, including
    // application history. No dump is printed or written to the host.
    const dataDigest = () =>
      digest(
        docker([
          'exec',
          id,
          'mariadb-dump',
          '--no-defaults',
          '--protocol=socket',
          '--user=root',
          '--single-transaction',
          '--no-create-info',
          '--skip-triggers',
          '--compact',
          '--complete-insert',
          '--hex-blob',
          '--order-by-primary',
          'fictional',
        ]),
      );
    await run({ sql, db: adapter(sql), dataDigest });
  } finally {
    docker(['stop', '--time', '4', id]);
    // Docker Desktop can return from stop just before --rm finishes.
    const exists = () =>
      docker(['ps', '--all', '--filter', 'id=' + id, '--quiet']);
    for (let n = 0; n < 40 && exists(); n++) await delay(200);
    assert.equal(exists(), '');
  }
}
