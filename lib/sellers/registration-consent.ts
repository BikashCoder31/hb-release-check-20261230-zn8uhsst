import type { DraftAnswers } from './draft-contract';

// A partially completed registration may be approved before its trading record exists.
// Never use this display status to approve a sale or to replace a later agreement.
export function showRegistrationConsent(stage: string, ready: boolean, hasTradingRecord: boolean) {
  return ['submitted','under_review','changes_requested'].includes(stage)
    || stage === 'approved_for_activation' && !ready && !hasTradingRecord;
}

// Use only owner-bound submitted registration answers for checklist progress.
// This is independent of approval and never grants commercial permissions.
export function acceptedRegistrationTerms(answers:DraftAnswers, terms:{version?:string;context:string}) {
  return Boolean(terms.version && terms.context && answers.hasBusinessTaxRegistration?.[0]==='no'
    && answers.managedAgreementAccepted?.[0]==='yes' && answers.applicationAcknowledgement?.[0]==='yes'
    && answers.managedAgreementVersion?.[0]===terms.version
    && answers.managedAgreementContext?.[0]===terms.context);
}
