import type { SpeedReport } from '@/lib/performance/metrics';
import type { SpeedOptions } from '@/lib/performance/options';
import { taskTime } from '@/lib/admin/task-time';

export function SpeedSettings({
  value: s,
  change,
}: {
  value: SpeedOptions;
  change: (s: SpeedOptions) => void;
}) {
  function toggle(
    key: 'photos' | 'background' | 'catalogue' | 'monitor' | 'edge',
    label: string,
  ) {
    return (
      <label className="flex min-h-11 items-start gap-3 py-2 font-medium">
        <input
          className="mt-1 size-5 shrink-0"
          type="checkbox"
          checked={s[key]}
          onChange={(e) => change({ ...s, [key]: e.target.checked })}
        />
        <span>{label}</span>
      </label>
    );
  }
  function field(
    key: 'quality' | 'slots' | 'hour' | 'batch' | 'slowMs' | 'memoryMb',
    label: string,
    min: number,
    max: number,
  ) {
    return (
      <label className="grid min-w-0 gap-1 font-medium">
        {label}
        <input
          aria-label={label}
          className="min-h-11 w-full rounded-lg border bg-background px-3"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          required
          value={Number.isFinite(s[key]) ? s[key] : ''}
          onChange={(e) => change({ ...s, [key]: e.target.valueAsNumber })}
        />
        <span className="text-sm font-normal">
          Choose {min} to {max}.
        </span>
      </label>
    );
  }
  return (
    <div className="grid min-w-0 gap-5">
      <fieldset className="min-w-0 space-y-2">
        <legend className="font-semibold">Photos</legend>
        {toggle('photos', 'Send smaller photos to smaller screens')}
        <p className="text-sm">
          Keep the originals. A higher quality can take longer to load.
        </p>
        {s.photos && (
          <>
            {field('quality', 'Photo quality', 65, 90)}
            {toggle(
              'background',
              'Prepare older product photos during a quiet hour',
            )}
            {s.background && (
              <>
                <p className="text-sm">
                  The scheduled health check must run during this hour. It skips
                  busy times and only prepares photos customers can see.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {field('hour', 'Start hour in Nepal (0 is midnight)', 0, 23)}
                  {field('batch', 'Photos per check', 1, 5)}
                </div>
              </>
            )}
            <details className="mt-2">
              <summary className="cursor-pointer font-medium">
                Refresh saved copies
              </summary>
              <p className="my-2 text-sm">
                Use this if a smaller photo looks wrong. After you save, the
                next visit makes a fresh copy. This uses extra storage.
              </p>
              <button
                type="button"
                className="min-h-11 rounded-lg border px-3"
                onClick={() => change({ ...s, refresh: s.refresh + 1 })}
                disabled={s.refresh === 2147483647}
              >
                Prepare new copies on save
              </button>
              <output>Photo version {s.refresh}</output>
            </details>
          </>
        )}
      </fieldset>
      <fieldset className="min-w-0 space-y-2 border-t pt-3">
        <legend className="font-semibold">Busy times</legend>
        {toggle(
          'catalogue',
          'Read the same public list once for visitors who arrive together',
        )}
        {field(
          'slots',
          'Home and Shop pages to prepare at once per worker',
          1,
          4,
        )}
        <p className="text-sm">
          Start with 2. Sign-in and checkout have their own path.
        </p>
        {toggle('edge', 'Allow a CDN to save copies of versioned site artwork')}
        <p className="text-sm">
          This needs an existing content delivery network (CDN) that follows our
          cache settings. It excludes uploads and personal pages.
        </p>
      </fieldset>
      <fieldset className="min-w-0 space-y-2 border-t pt-3">
        <legend className="font-semibold">Speed checks</legend>
        {toggle('monitor', 'Show slow pages and memory warnings')}
        {s.monitor && (
          <div className="grid gap-3 sm:grid-cols-2">
            {field('slowMs', 'Slow after (milliseconds)', 250, 5000)}
            {field('memoryMb', 'Memory warning (MB)', 128, 16384)}
          </div>
        )}
      </fieldset>
    </div>
  );
}

export function SpeedOverview({ report: r }: { report?: SpeedReport }) {
  const trouble = r?.sections.some((row) => row.errors);
  const slow = r?.memoryWarning || r?.sections.some((row) => row.slow);
  const status = !r
    ? 'Checks are off'
    : trouble
      ? 'Some requests failed'
      : slow
        ? 'Needs attention'
        : !r.sections.length
          ? 'Waiting for visits'
          : 'Within your limits';
  return (
    <section
      aria-label="Website speed"
      className="min-w-0 space-y-3 rounded-2xl border bg-card p-4"
    >
      <h2 className="font-heading text-xl">Website speed · {status}</h2>
      {r && (
        <>
          <p className="text-sm">
            Up to 300 requests from the last hour on this server process.
            Times include waiting on the server. Reload to check again.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {r.sections.map((row) => (
              <div key={row.section} className="rounded-xl bg-muted p-3">
                <strong>
                  {row.section} · {row.p95} ms
                </strong>
                <p className="text-sm">
                  {row.count} checked · {row.errors} failed · longest wait{' '}
                  {row.waiting} ms
                </p>
                {row.atLimit > 0 && (
                  <p className={row.slow ? 'font-semibold' : 'text-sm'}>
                    {row.atLimit} of {row.count} took {r.slowMs} ms or longer.
                  </p>
                )}
              </div>
            ))}
          </div>
          {r.sections.length > 0 && (
            <p className="text-sm">
              At least 95% of requests finished within the time shown for each
              group.
            </p>
          )}
          <p>
            {r.ram !== null
              ? 'Memory used · ' + r.ram + ' MB'
              : 'Memory reading unavailable'}
            {r.memoryWarning ? ' · Above your limit' : ''}
          </p>
          {(slow || trouble) && (
            <p>
              Check the recent times below.{' '}
              {r.backgroundEnabled
                ? 'If the server is busy, pause work on older photos and check again.'
                : 'Work on older photos is already off.'}
            </p>
          )}
          <details>
            <summary className="cursor-pointer font-semibold">
              Photo work and recent checks
            </summary>
            <p className="mt-2">
              Since this server process started · {r.made} photos prepared · {r.hits} server copies reused
              {' '}· {r.browserReuses} browser copies confirmed · {r.joined} repeat list reads saved
            </p>
            <p>
              {r.lastRun
                ? 'Last photo check · ' + taskTime(r.lastRun) + ' Nepal time'
                : 'No background photo checks recorded here yet.'}
            </p>
            <p>
              {r.ready} ready · {r.skipped} skipped · {r.failed} failed
            </p>
            <ul className="mt-2 text-sm">
              {r.history.map((row, i) => (
                <li key={i}>
                  {taskTime(row.at)} · {row.section} · {row.ms} ms
                  {row.failed ? ' · Failed' : ''}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
