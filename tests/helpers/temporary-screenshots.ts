import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export async function temporaryScreenshots(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'hb-screenshots-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return (name: string, width: number) => join(directory, `${name}-${width}.png`);
}
