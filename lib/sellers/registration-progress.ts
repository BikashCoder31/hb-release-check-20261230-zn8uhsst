import type { DraftAnswers } from './draft-contract';
import { registrationAddressIssue } from './registration-address';
import { sellerContactNumberIssue } from './contact-phone';

export const registrationSteps = [
  ['How you’ll sell', '', 'How do you want to sell?'],
  ['Your business', 'Name, type, PAN', 'Your business'],
  ['Contact & pickup', 'Email, phone and address', 'Contact & pickup'],
  ['Documents', 'Upload files', 'Documents'],
  ['Agree & submit', '', 'Agree & submit'],
] as const;
export const contactStep = 2;

// A bookmark only. The wizard and submission API still enforce their own checks.
export function registrationResumeStep(answers: DraftAnswers, emailVerified: boolean) {
  if (!['yes', 'no'].includes(answers.hasBusinessTaxRegistration?.[0] ?? '')) return 0;
  const saved = answers.registrationStep?.[0];
  const contactReady = emailVerified && !sellerContactNumberIssue(answers.phone?.[0] ?? '', answers.phoneCountry?.[0])
    && !registrationAddressIssue(key => answers[key]?.[0] ?? '');
  if (saved !== undefined && /^[0-4]$/.test(saved)) {
    return contactReady ? Number(saved) : Math.min(Number(saved), contactStep);
  }
  // Older drafts have no bookmark. Suggest the first unfinished part.
  if (!answers.legalName?.[0]?.trim()) return 1;
  return contactReady ? 3 : contactStep;
}
