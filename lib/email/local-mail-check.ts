import { SIMULATED_RECORD_LABEL } from '../staging/environment';
import { localServiceChecksAllowed, type LocalServiceCheckBindings } from '../staging/service-checks';
import { sendStaffAccessNotice } from './account-security';
import { captureLocalMail } from './local-capture';

export type LocalMailCheckBindings = LocalServiceCheckBindings;
export type LocalMailCheck = {
  eligible: boolean;
  state: 'ready' | 'blocked' | 'passed' | 'failed';
  message: string;
  checkedAt: number | null;
};

export function localMailCheckStatus(bindings: LocalMailCheckBindings): LocalMailCheck {
  if (!localServiceChecksAllowed(bindings)) {
    return {
      eligible: false, state: 'blocked', checkedAt: null,
      message: 'Open the checked local preview to test email safely.',
    };
  }
  return {
    eligible: true, state: 'ready', checkedAt: null,
    message: 'Check a sample email in a test inbox. No one will get an email.',
  };
}

export async function runLocalMailCheck(bindings: LocalMailCheckBindings): Promise<LocalMailCheck> {
  const status = localMailCheckStatus(bindings);
  if (!status.eligible) return status;

  // Give the real template a private, single-use capture destination. No
  // Worker bindings, addresses from accounts or delivery jobs enter it.
  const recipient = 'mail-check@local.hastabazaar.test';
  const sample = 'Sample <preview> & email check';
  const inbox: string[] = [];
  try {
    await sendStaffAccessNotice({
      HASTABAZAAR_RUNTIME_ENV: 'local_staging',
      EMAIL: {
        configured: true,
        async send(message) {
          if (message.to !== recipient) throw new Error('Unexpected recipient.');
          const receipt = await captureLocalMail(message, undefined, {
            receipt: 'memory',
            async write(contents) { inbox.push(contents); },
          });
          if (receipt.transport !== 'capture' || receipt.outcome !== 'captured' || receipt.receipt !== 'memory') {
            throw new Error('Missing capture receipt.');
          }
        },
      },
    }, recipient, sample);
    const record = JSON.parse(inbox[0]);
    if (inbox.length !== 1 || record.to !== recipient || record.simulationLabel !== SIMULATED_RECORD_LABEL ||
      !Number.isSafeInteger(record.capturedAt) || !record.subject.trim() ||
      !record.text.includes(sample) || !record.html.includes('Sample &lt;preview&gt; &amp; email check') ||
      record.html.includes(sample)) {
      throw new Error('Incorrect sample message.');
    }
    return {
      eligible: true, state: 'passed', checkedAt: Date.now(),
      message: 'The test inbox got the sample in both plain text and HTML. No email was sent.',
    };
  } catch {
    return {
      eligible: true, state: 'failed', checkedAt: Date.now(),
      message: 'We could not check the sample email. No email was sent. Try again.',
    };
  }
}
