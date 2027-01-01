import { readControl } from '../control-centre/access';
import { disabledSpeed, type SpeedOptions } from './options';
import { measure, metrics } from './metrics';

export async function speedOptions(db: D1Database) {
  try {
    const { enabled, setting } = await readControl(db, 'websitePerformance');
    return enabled && setting.rule.speed ? setting.rule.speed : disabledSpeed;
  } catch {
    return disabledSpeed;
  }
}

// Share only identical, simultaneous public list reads. Never reuse resolved
// lists after an edit, or share prices, inventory, a viewer or a rendered page.
type PublicList =
  | 'categories'
  | 'occasions'
  | 'homeCategories'
  | 'homeOccasions';
const inflight = new WeakMap<D1Database, Map<string, Promise<unknown>>>();
export async function publicList<T>(
  db: D1Database,
  settings: SpeedOptions | undefined,
  list: PublicList,
  load: () => Promise<T>,
): Promise<T> {
  if (!settings?.catalogue || 'WebSocketPair' in globalThis) return load();
  let jobs = inflight.get(db);
  if (!jobs) {
    jobs = new Map();
    inflight.set(db, jobs);
  }
  const key = list + '-' + settings.refresh;
  const active = jobs.get(key);
  if (active) {
    if (settings.monitor) metrics(db).joined++;
    return structuredClone(await active) as T;
  }
  const job = load();
  jobs.set(key, job);
  try {
    return structuredClone(await job);
  } finally {
    jobs.delete(key);
  }
}

// Only public catalogue loads use these slots. Cart, login, order, payment
// and job handlers never wait behind this queue. No shared workerd I/O.
type Lane = { active: number; waiting: (() => void)[] };
const lanes = new WeakMap<D1Database, Lane>();
export async function storefrontPage<T>(
  db: D1Database,
  section: 'Home' | 'Shop',
  load: (s: SpeedOptions) => Promise<T>,
) {
  const arrival = performance.now();
  let options = await speedOptions(db);
  if (options === disabledSpeed || 'WebSocketPair' in globalThis)
    return measure(
      db,
      options,
      section,
      () => load(options),
      performance.now() - arrival,
    );
  let lane = lanes.get(db);
  if (!lane) {
    lane = { active: 0, waiting: [] };
    lanes.set(db, lane);
  }
  const queued = lane.active >= options.slots || lane.waiting.length > 0;
  if (queued) {
    await new Promise<void>((resolve) => lane!.waiting.push(resolve));
    // An operator may have paused preparation or changed quality during this wait.
    options = await speedOptions(db);
  } else lane.active++;
  const state = metrics(db);
  state.busy = lane.active;
  if (options.monitor) state.peak = Math.max(state.peak, state.busy);
  try {
    return await measure(
      db,
      options,
      section,
      () => load(options),
      performance.now() - arrival,
    );
  } finally {
    lane.active--;
    while (lane.waiting.length && lane.active < options.slots) {
      lane.active++;
      lane.waiting.shift()!();
    }
    state.busy = lane.active;
  }
}
