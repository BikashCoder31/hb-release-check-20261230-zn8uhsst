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

// This queue is per Node worker. Checkout, sign-in, payments and jobs do
// not use it. Rotate between types of visit, keeping arrival order within
// each one, so a burst of complex searches cannot strand the homepage.
const types = ['Home', 'Shop', 'Many filters'] as const;
type Visit = (typeof types)[number];
type Start = (options: SpeedOptions) => void;
type Lane = {
  active: number;
  limit: number;
  checking: boolean;
  next: number;
  waiting: Record<Visit, Start[]>;
};
const lanes = new WeakMap<D1Database, Lane>();

async function admit(db: D1Database, lane: Lane) {
  if (lane.checking || lane.active >= lane.limit) return;
  lane.checking = true;
  try {
    while (lane.active < lane.limit) {
      let index = lane.next;
      while (!lane.waiting[types[index]].length) {
        index = (index + 1) % types.length;
        if (index === lane.next) return;
      }
      // Queue BEFORE the settings lookup. Otherwise a large burst sends one
      // query per visitor to the database even when no page slot is free.
      // Check again on each admission, including after a scheduled change.
      const options = await speedOptions(db);
      lane.limit = options.slots;
      if (lane.active >= lane.limit) return;
      const start = lane.waiting[types[index]].shift()!;
      lane.next = (index + 1) % types.length;
      lane.active++;
      start(options);
    }
  } finally {
    lane.checking = false;
  }
}

export async function storefrontPage<T>(
  db: D1Database,
  section: 'Home' | 'Shop',
  load: (s: SpeedOptions) => Promise<T>,
  manyFilters = false,
) {
  const arrival = performance.now();
  // Never share request-bound I/O between Worker events.
  if ('WebSocketPair' in globalThis) {
    const options = await speedOptions(db);
    return measure(
      db,
      options,
      section,
      () => load(options),
      performance.now() - arrival,
    );
  }
  let lane = lanes.get(db);
  if (!lane) {
    lane = {
      active: 0,
      limit: 1,
      checking: false,
      next: 0,
      waiting: { Home: [], Shop: [], 'Many filters': [] },
    };
    lanes.set(db, lane);
  }
  const visit = section === 'Shop' && manyFilters ? 'Many filters' : section;
  const options = await new Promise<SpeedOptions>((start) => {
    lane.waiting[visit].push(start);
    void admit(db, lane);
  });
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
    state.busy = lane.active;
    void admit(db, lane);
  }
}
