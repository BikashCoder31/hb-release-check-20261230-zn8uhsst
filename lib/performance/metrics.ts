import type { SpeedOptions } from './options';
type Section = 'Home' | 'Shop' | 'Photo' | 'Categories' | 'Banner';
type Sample = {
  section: Section;
  at: number;
  ms: number;
  wait: number;
  failed: boolean;
};
function empty() {
  return {
    samples: [] as Sample[],
    hits: 0,
    browserReuses: 0,
    made: 0,
    joined: 0,
    ready: 0,
    skipped: 0,
    failed: 0,
    lastRun: 0,
    busy: 0,
    peak: 0,
  };
}
// Never retain a URL, search, user, IP, file name or any query parameters.
const counters = new WeakMap<D1Database, ReturnType<typeof empty>>();
export function metrics(db: D1Database) {
  let state = counters.get(db);
  if (!state) {
    state = empty();
    counters.set(db, state);
  }
  return state;
}
export async function measure<T>(
  db: D1Database,
  options: SpeedOptions,
  section: Section,
  work: () => Promise<T>,
  wait = 0,
) {
  if (!options.monitor) return work();
  const start = performance.now();
  let failed = true;
  try {
    const result = await work();
    failed = result instanceof Response && result.status >= 500;
    // A 304 confirms the browser's copy. It may avoid a server file read
    // altogether. Keep the two counts separate, without recording image IDs.
    if (section !== 'Home' && section !== 'Shop' && result instanceof Response && result.status === 304)
      metrics(db).browserReuses++;
    return result;
  } finally {
    const state = metrics(db);
    state.samples.push({
      section,
      at: Date.now(),
      ms: Math.round(performance.now() - start + wait),
      wait: Math.round(wait),
      failed,
    });
    if (state.samples.length > 300) state.samples.shift();
  }
}
export function speedReport(
  db: D1Database,
  options: SpeedOptions,
  now = Date.now(),
) {
  const { samples, ...counts } = metrics(db);
  const recent = samples.filter((s) => s.at >= now - 3600000 && s.at <= now);
  const sections = (
    ['Home', 'Shop', 'Photo', 'Categories', 'Banner'] as const
  ).flatMap((section) => {
    const rows = recent
      .filter((row) => row.section === section)
      .sort((a, b) => a.ms - b.ms);
    if (!rows.length) return [];
    const p95 = rows[Math.ceil(rows.length * 0.95) - 1].ms;
    return [
      {
        section,
        count: rows.length,
        atLimit: rows.filter((row) => row.ms >= options.slowMs).length,
        p95,
        errors: rows.filter((row) => row.failed).length,
        waiting: Math.max(...rows.map((row) => row.wait)),
        slow: p95 >= options.slowMs,
      },
    ];
  });
  let ram: number | null = null;
  try {
    if (
      typeof process.memoryUsage === 'function' &&
      !('WebSocketPair' in globalThis)
    )
      ram = Math.ceil(process.memoryUsage().rss / 1048576);
  } catch {
    /* runtime without process information */
  }
  return {
    ...counts,
    slowMs: options.slowMs,
    backgroundEnabled: options.photos && options.background,
    ram,
    memoryWarning: ram !== null && ram >= options.memoryMb,
    sections,
    history: recent.slice(-8).reverse(),
  };
}
export type SpeedReport = ReturnType<typeof speedReport>;
