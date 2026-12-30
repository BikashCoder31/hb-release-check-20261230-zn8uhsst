'use client';

import { taskTime } from '@/lib/admin/task-time';
import type { DiscoveryReport } from '@/lib/catalog/discovery-report';
import type { SeasonSettings } from '@/lib/catalog/gift-seasons';
import { seasonFields, seasonWindow, type Season } from '@/lib/catalog/season-settings';

export type GiftTools = {
  actorId: string;
  settings: SeasonSettings;
  report: DiscoveryReport | undefined;
};

const input = 'min-h-11 w-full min-w-0 max-w-full rounded-lg border bg-white px-2 text-base';

export function GiftSeasonFields({ season, suggestions, listId }: {
  season: Season; suggestions: readonly string[]; listId: string;
}) {
  const fields = seasonFields(season);
  return <details className="min-w-0 rounded-xl border bg-muted/30 px-3 text-sm sm:col-span-2">
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">Group and gift season</summary>
    <div className="space-y-3 pb-4">
      <p>Use the same names for occasions that belong together. Smaller numbers come first.</p>
      <label className="grid min-w-0 gap-1">Group in English
        <input name="season.english" className={input} maxLength={80} list={listId} defaultValue={fields.english} />
      </label>
      <datalist id={listId}>{suggestions.map(name => <option value={name} key={name}>{name}</option>)}</datalist>
      <label className="grid min-w-0 gap-1">Group in Nepali
        <input name="season.nepali" lang="ne" className={input} maxLength={80} defaultValue={fields.nepali} />
      </label>
      <label className="grid min-w-0 gap-1">Group order
        <input name="season.order" className={input} type="number" min={0} max={100000} step={1} defaultValue={fields.order} />
      </label>
      <p>Highlight this occasion during these dates. Leave both empty to remove the highlight. The occasion stays on the list while visible.</p>
      <label className="grid min-w-0 gap-1">Start in Nepal time
        <input name="season.from" className={input} type="datetime-local" defaultValue={fields.from} />
      </label>
      <label className="grid min-w-0 gap-1">End in Nepal time
        <input name="season.until" className={input} type="datetime-local" defaultValue={fields.until} />
      </label>
      <label className="grid min-w-0 gap-1">Why change the group or dates?
        <input name="season.reason" className={input} maxLength={300} />
      </label>
      <p>Choose Save entry to preview these changes before you confirm.</p>
    </div>
  </details>;
}

function Report({ report }: { report: NonNullable<DiscoveryReport> }) {
  if (report.state === 'paused') return <p>Visits are off in the site’s analytics settings. No counts are shown.</p>;
  const names = new Map([['/shop', 'Shop'], ['/categories', 'Categories'], ['/occasions', 'Gift occasions']]);
  const rows = [
    ...report.directories.map(row => ({ ...row, name: names.get(row.path) })),
    ...report.occasions.map(row => ({ ...row, name: [row.nameEn, row.nameNe].filter(Boolean).join(' · ') + ' products' })),
  ];
  return <>
    <p>Last {report.days} days. We show counts only after at least {report.minimum} different browser sessions.</p>
    <p>Product views use today’s gift tags. One product can count for several occasions. These counts don’t tell us what people searched for.</p>
    {rows.length ? <dl className="divide-y">{rows.map((row, index) =>
      <div key={index} className="flex flex-wrap justify-between gap-x-4 py-2">
        <dt className="font-semibold">{row.name}</dt>
        <dd>{Number(row.views).toLocaleString('en-NP')} views · {Number(row.sessions).toLocaleString('en-NP')} sessions</dd>
      </div>)}</dl> : <p>No groups have enough visits to show yet.</p>}
  </>;
}

export function GiftSeasonOverview({ settings, report }: GiftTools) {
  return <section id="gift-seasons" className="mb-4 space-y-2 rounded-xl border bg-[#fffdf9] p-4 text-sm wrap-anywhere" aria-label="Gift seasons">
    <h3 className="text-base font-semibold">Gift seasons · <span lang="ne">उपहारका अवसर</span></h3>
    {!settings ? <p>Gift season storage is unavailable. You can still edit occasions.</p>
      : !settings.enabled ? <p>Gift seasons are paused. Super Admin can turn them on in the Control Centre. Your dates are saved.</p>
        : <p>Edit an occasion, then open Group and gift season. Find a Gift shows all current highlights. The occasion page features the first one.</p>}
    {settings && settings.changes.length > 0 && <details>
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Recent season changes</summary>
      <ol className="divide-y">{settings.changes.map((row, index) => <li key={index} className="py-2">
        <strong>{row.name}</strong> · {row.season.groupName || 'No group'} · {seasonWindow(row.season)}
        <p>{row.actor || 'Super Admin'} · {taskTime(row.at)} Nepal time · {row.reason}</p>
      </li>)}</ol>
    </details>}
    {report !== null && <details>
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Gift discovery report</summary>
      <div className="space-y-2">{report ? <Report report={report} /> : <p>Visit counts are unavailable. Try again later.</p>}</div>
    </details>}
  </section>;
}
