import type { SystemHealthOverview } from '@/lib/operations/system-health-workspace';

export const healthStatusLabels = {
  working: 'Working',
  unchecked: 'Unverified',
  attention: 'Needs attention',
  off: 'Off',
} as const;

type HealthStatus = keyof typeof healthStatusLabels;
type Service = SystemHealthOverview['services'][number];
type ProbeResult = boolean | null;

type OrderMailCheck = {
  pending: number;
  oldestAgeMinutes: number;
  overdueFirstAttempts: boolean;
  exhausted: number;
  uncertain: number;
  providerBlockedUntil: number | null;
};

type ManualChecks = {
  website: ProbeResult;
  database: ProbeResult;
  orderMail: OrderMailCheck | null;
};

export type HealthCheck = {
  id: string;
  label: string;
  status: HealthStatus;
  note: string;
};

export type ManualCheckRun = { checks: HealthCheck[]; checkedAt: number };

const timestamp = new Intl.DateTimeFormat('en-NP', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kathmandu',
});

export function healthTimestamp(value: number) {
  return timestamp.format(value);
}

function observationStatus(service?: Service): HealthStatus {
  if (service?.state === 'degraded' || service?.state === 'action_needed') return 'attention';
  if (service?.state === 'healthy' && service.lastObservedAt != null) return 'working';
  return 'unchecked';
}

function observedCheck(id: string, label: string, observation: Service | undefined, missing: string): HealthCheck {
  const status = observationStatus(observation);
  const at = observation?.lastObservedAt;
  const note = at != null
    ? `Last recorded ${healthTimestamp(at)} Nepal time.`
    : status === 'attention' ? 'The scheduled check is overdue.' : missing;
  return { id, label, status, note };
}

function withProbe(check: HealthCheck, probe: ProbeResult | undefined, passed: string, failed: string): HealthCheck {
  if (probe === undefined) return check;
  if (probe === false) return { ...check, status: 'attention', note: failed };
  if (check.status === 'attention') return check;
  if (probe === true) return { ...check, status: 'working', note: passed };
  return { ...check, status: 'unchecked', note: 'Could not run this check. Try again.' };
}

function orderMailCheck(sender: HealthCheck, queue: OrderMailCheck | null | undefined): HealthCheck {
  const check: HealthCheck = { id: 'order-mail', label: 'Order emails', status: 'unchecked', note: 'Run the checks to count waiting emails.' };
  if (!queue) return queue === null ? { ...check, note: 'Could not count waiting emails. Try again.' } : check;
  const pending = queue.pending ? `${queue.pending} waiting, oldest ${queue.oldestAgeMinutes} min` : 'No emails waiting';
  if (queue.overdueFirstAttempts) return { ...check, status: 'attention', note: `${pending} · first attempts overdue` };
  if (queue.exhausted > 0 || queue.uncertain > 0) return { ...check, status: 'attention', note: 'Delivery outcomes need review' };
  if (queue.providerBlockedUntil) return { ...check, status: 'attention', note: 'Mail provider is temporarily paused' };
  if (sender.status === 'working') return { ...check, status: 'working', note: pending };
  if (sender.status === 'attention') return { ...check, status: 'attention', note: `${pending} · sender needs attention` };
  return { ...check, note: `${pending}. This count cannot confirm delivery.` };
}

function photoStorageCheck(publicFiles?: Service, privateFiles?: Service): HealthCheck {
  const check = { id: 'photos', label: 'Photo storage' };
  const files = [
    { kind: 'private', service: privateFiles },
    { kind: 'public', service: publicFiles },
  ];
  const issue = files.find(file => observationStatus(file.service) === 'attention');
  if (issue) {
    const at = issue.service?.lastObservedAt;
    const last = at == null ? '' : ` Last recorded ${healthTimestamp(at)} Nepal time.`;
    return { ...check, status: 'attention', note: `Review access to ${issue.kind} files.${last}` };
  }
  const missing = files.filter(file => observationStatus(file.service) === 'unchecked').map(file => file.kind);
  if (missing.length) {
    return { ...check, status: 'unchecked', note: `No recent record of ${missing.join(' and ')} files opening for someone with access.` };
  }
  return { ...check, status: 'working', note: 'Public and private files opened recently.' };
}

export function systemHealthChecks(services: SystemHealthOverview['services'], manual?: ManualChecks): HealthCheck[] {
  const service = (key: string) => services.find(row => row.serviceKey === key);
  const website = observedCheck('website', 'Website', service('application.availability'), 'Run the checks to see if the site responds.');
  const database = observedCheck('database', 'Database and schema', service('database.readiness'), 'Run the checks to test the database.');
  const sender = observedCheck('sender', 'Automatic sender', service('email.sender'), 'No sender run is recorded here.');
  return [
    withProbe(website, manual?.website, 'The site responded on this server.', 'The site did not respond as expected on this server.'),
    withProbe(database, manual?.database, 'The database and its tables passed the checks.', 'The database or its tables failed a check.'),
    orderMailCheck(sender, manual?.orderMail),
    photoStorageCheck(service('files.public'), service('files.private')),
    sender,
    observedCheck('reminders', 'Due-reminder checks', service('email.evaluator'), 'No check for due reminders is recorded here.'),
    { id: 'sms', label: 'SMS', status: 'off', note: 'Not built yet' },
  ];
}
