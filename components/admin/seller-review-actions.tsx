'use client';

import { askBeforeChange } from '@/components/ui/ask-before-change';
import { FormGuide } from '@/components/forms/form-guide';
import { useSellerReviewProgress } from './seller-review-progress';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, FilePenLine, SearchCheck, XCircle } from 'lucide-react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { SellerReviewAction } from '@/lib/db/repositories/seller-applications';
import type { FirstOpeningConsent, FirstOpeningPreview } from '@/lib/managed-commerce/first-opening';
import { payoutFixDocumentNames, type ApplicationDocumentProblem } from '@/lib/sellers/payout-fixes';
import { ConfiguredFields } from '@/components/forms/configured-fields';
import { usePublishedFormConfig } from '@/components/forms/form-config-client';
import { configuredJsonPayload, readConfiguredSubmission } from '@/lib/forms/client-submission';
import { clearSessionAttempt, getOrCreateSessionAttempt, hasSessionAttempt, sessionAttemptKey } from '@/lib/forms/client-attempt';

const FORM_ID = 'staff.seller-review-action';
const BASE_KEYS = ['action', 'reason', 'payoutAccountReference', 'settlementTermsReference', 'firstOpening', 'requestId', 'formVersion'];
// Hydrate the absent server snapshot; own attempt mutations rerender the client.
const subscribeToAttempt = () => () => undefined;

interface ActionDefinition {
  action: SellerReviewAction;
  label: string;
  title: string;
  description: string;
  variant: 'default' | 'outline' | 'destructive';
  icon: typeof CheckCircle2;
}

const definitions: Record<SellerReviewAction, ActionDefinition> = {
  start_review: {
    action: 'start_review',
    label: 'Start review',
    title: 'Start reviewing this application?',
    description:
      'The application will move into the review queue and the action will be recorded.',
    variant: 'default',
    icon: SearchCheck,
  },
  request_changes: {
    action: 'request_changes',
    label: 'Ask seller to fix details',
    title: 'Send this application back for changes?',
    description:
      'The seller will need to correct the issues in your review note before resubmitting.',
    variant: 'outline',
    icon: FilePenLine,
  },
  review_maker_number: {
    action: 'review_maker_number',
    label: 'Confirm ID number',
    title: 'Have you checked this ID number?',
    description: 'This records your check of the maker’s ID number. Selling and payouts still have separate checks.',
    variant: 'default',
    icon: CheckCircle2,
  },
  approve_for_activation: {
    action: 'approve_for_activation',
    label: 'Approve for activation',
    title: 'Approve this maker’s application?',
    description:
      'This records application approval. Complete the live trading requirements before the maker can start selling.',
    variant: 'default',
    icon: CheckCircle2,
  },
  approve: {
    action: 'approve',
    label: 'Approve seller',
    title: 'Approve this seller?',
    description:
      'Documents will be marked verified and the account will receive seller access.',
    variant: 'default',
    icon: CheckCircle2,
  },
  approve_fix_before_payout: {
    action: 'approve_fix_before_payout',
    label: 'Approve · fix before payout',
    title: 'Approve this shop with fixes due before payout?',
    description: 'The seller can add products and take orders when ready. Send the saved document notes to the seller and keep payouts on hold until the fixes are verified.',
    variant: 'default',
    icon: CheckCircle2,
  },
  reject: {
    action: 'reject',
    label: 'Reject…',
    title: 'Reject this application?',
    description:
      'This closes the current application. The reason is retained in the audit history.',
    variant: 'destructive',
    icon: XCircle,
  },
};

const registrationApproval = {
  ...definitions.approve,
  description: 'The seller will be able to submit products for review. Listings require separate approval before publication. Verify documents and payout requirements through their own review processes.',
};
const registrationActivationApproval = {
  ...definitions.approve_for_activation,
  description: 'This records maker readiness and allows product submissions for review. Activation, document verification, and publication each require their own review.',
};

function OpeningChecks({ review, pending, onChange }: { review: FirstOpeningPreview | null; pending: boolean; onChange: () => void }) {
  const [automatic, setAutomatic] = useState(false);
  const [other, setOther] = useState(false);
  const checks = review ? [
    ['supplierRegistrationTaxAssessmentConfirmed', `I checked that ${review.maker} meets the registration and tax rules above.`],
    ['ownershipConfirmed', 'The maker owns the goods until the customer buys them. The agreed ownership and risk of loss or damage match the company review.'],
    ['payoutBeneficiaryConfirmed', `${review.payee} earns 88% of the agreed product value. Hastabazaar keeps 12%.`],
  ] : [];
  return <fieldset disabled={pending} onChange={onChange} className="min-w-0 space-y-3 rounded-lg border bg-muted/30 p-4 text-sm leading-6 wrap-anywhere">
    <legend className="px-1 font-semibold">How should this shop open for orders?</legend>
    <label className="flex items-start gap-3">
      <input type="radio" name="openingMode" value="manual" checked={!automatic} className="mt-1 h-4 w-4 shrink-0"
        onChange={() => {setAutomatic(false); setOther(false);}} />
      <span><strong>Manual</strong><br/>Approve the application now. A Super Admin checks the terms and turns on orders later.</span>
    </label>
    <label className="flex items-start gap-3">
      <input type="radio" name="openingMode" value="automatic" checked={automatic} disabled={!review}
        className="mt-1 h-4 w-4 shrink-0" onChange={() => setAutomatic(true)} />
      <span><strong>Automatic</strong><br/>{review
        ? 'When a Super Admin publishes the first approved product, use the company approval and open for orders if all checks pass.'
        : 'Unavailable. Check this maker’s details and the company approval under “Open the shop for orders”.'}</span>
    </label>
    <p className="font-medium">A reviewer still checks every product before it goes live.</p>
    {automatic && review && <>
    <p className="border-t pt-3"><strong>{review.issuer} · {review.reference}</strong><br/>{review.eligibility}</p>
    {checks.map(([name, text]) => <label key={name} className="flex items-start gap-3">
      <input type="checkbox" name={name} className="mt-1 h-4 w-4 shrink-0" />
      <span>{text}</span>
    </label>)}
    <label className="block font-medium">Where are the agreed terms kept?
      <select name="termsLocation" defaultValue="" onChange={event => setOther(event.target.value === 'other')}
        className="mt-1 min-h-11 w-full min-w-0 rounded-md border bg-background px-2 font-normal">
        <option value="">Choose a file location</option>
        <option>Hastabazaar company review file</option>
        <option>Separate shop agreement kept by Hastabazaar</option>
        <option value="other">Another file</option>
      </select>
    </label>
    {other && <label className="block font-medium">File location or reference
      <input type="text" name="otherTermsLocation" maxLength={240} autoComplete="off"
        className="mt-1 min-h-11 w-full rounded-md border bg-background px-3 font-normal"/>
      <span className="block text-xs font-normal">Use 8 to 240 characters. Leave out ID and bank numbers.</span>
    </label>}
    </>}
  </fieldset>;
}

function readOpeningChecks(form: HTMLFormElement, review: FirstOpeningPreview | null): FirstOpeningConsent | undefined {
  const data = new FormData(form);
  if (data.get('openingMode') !== 'automatic') return;
  if (!review) throw new Error('Automatic opening is unavailable. Review the company approval first.');
  const registration = data.has('supplierRegistrationTaxAssessmentConfirmed');
  const ownership = data.has('ownershipConfirmed');
  const payout = data.has('payoutBeneficiaryConfirmed');
  const place = data.get('termsLocation');
  const location = place === 'other' ? data.get('otherTermsLocation') : place;
  const termsLocation = typeof location === 'string' ? location.trim() : '';
  if (!registration || !ownership || !payout || termsLocation.length < 8 || termsLocation.length > 240 || /[\p{Cc}<>]/u.test(termsLocation))
    throw new Error('Confirm all three checks and where the terms are kept, or choose Manual to approve only the application.');
  return { scopeDigest: review.scopeDigest, approvalId: review.approvalId, termsLocation,
    supplierRegistrationTaxAssessmentConfirmed: registration, ownershipConfirmed: ownership, payoutBeneficiaryConfirmed: payout };
}

export function SellerReviewActions({
  sellerId,
  status,
  participationRoute,
  applicationStage,
  registrationIntake = false,
  registrationVersion,
  managedIdentityDetailId,
  firstOpening,
  canApproveRegistration = false,
  documentProblems = [],
  canApproveWithFixes = false,
}: {
  sellerId: string;
  status: string;
  participationRoute?: 'registered_seller' | 'managed_maker' | null;
  applicationStage?: string | null;
  registrationIntake?: boolean;
  registrationVersion?: number;
  managedIdentityDetailId?: string;
  firstOpening?: FirstOpeningPreview | null;
  canApproveRegistration?: boolean;
  documentProblems?: readonly ApplicationDocumentProblem[];
  canApproveWithFixes?: boolean;
}) {
  const router = useRouter();
  const catalog = usePublishedFormConfig(FORM_ID);
  const formRef = useRef<HTMLFormElement>(null);
  const fingerprint = useRef<string | null>(null);
  const attemptKey = sessionAttemptKey(FORM_ID, sellerId);
  const [, setAttemptRevision] = useState(0);
  const attemptPresent = useSyncExternalStore(subscribeToAttempt,
    () => hasSessionAttempt(attemptKey), () => false);
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<(ActionDefinition & { firstOpening?: FirstOpeningConsent }) | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const progress = useSellerReviewProgress(sellerId);
  const [startedFor, setStartedFor] = useState<string | null>(null);
  // Only a confirmed start can expose the note early. Decisions still need the
  // refreshed record, including current document problems and approval rights.
  const loadingReview = status === 'submitted' && startedFor === sellerId;
  // A slow record refresh should never resend a decision or reset the note.
  const recheckDocuments = useEffectEvent(() => router.refresh());
  useEffect(() => {
    if (!loadingReview) return;
    const retry = window.setTimeout(() => recheckDocuments(), 4000);
    return () => window.clearTimeout(retry);
  }, [loadingReview, sellerId]);
  const [payoutAccountReference, setPayoutAccountReference] = useState('');
  const [settlementTermsReference, setSettlementTermsReference] = useState('');

  const needsFixBeforeApproval = documentProblems.some(problem=>problem.neededBefore==='approval');
  const registeredActions = [
    definitions.reject,
    { ...definitions.request_changes, label:'Hold, ask to fix first' },
    ...(!documentProblems.length ? [registrationIntake ? registrationApproval : definitions.approve]
      : canApproveWithFixes && !needsFixBeforeApproval ? [definitions.approve_fix_before_payout] : []),
  ];
  const numberOnly = participationRoute === 'managed_maker' && Boolean(managedIdentityDetailId);
  const actions = applicationStage === 'approved_for_activation' || numberOnly && applicationStage === 'active'
    ? numberOnly ? [definitions.review_maker_number] : []
    : status === 'submitted'
      ? [definitions.start_review]
      : status === 'under_review'
        ? participationRoute === 'managed_maker' ? [
            definitions.reject,
            numberOnly ? {
              ...definitions.approve_for_activation,
              title: 'Approve this application and confirm the ID number?',
              description: 'Confirm that you checked the maker’s ID number. The ID file is optional. Selling and payouts still have separate checks.',
            } : registrationIntake ? registrationActivationApproval : definitions.approve_for_activation,
            definitions.request_changes,
          ] : registeredActions
        : [];

  const available = (registrationIntake || numberOnly) && !canApproveRegistration
    ? actions.filter(item => !item.action.startsWith('approve') && item.action !== 'review_maker_number') : actions;
  const showOpening = available.some(item => item.action === 'approve_for_activation') && firstOpening !== undefined;
  const waitingForSeller = status === 'needs_changes' || (status === 'under_review' && progress?.pendingStatus === 'needs_changes');
  if (waitingForSeller || available.length === 0) {
    return (
      <div className="space-y-3">
        <output className="block text-sm font-medium" aria-live="polite">{message}</output>
        <p className="text-sm leading-6 text-muted-foreground">{waitingForSeller ? 'Waiting for the seller to update the application. You can review it again after they send the changes.' : 'No review action is available for this application status.'}</p>
      </div>
    );
  }

  function prepare(definition: ActionDefinition, form: HTMLFormElement | null) {
    setError('');
    if (definition.action !== 'start_review' && reason.trim().length < 8) {
      setError('Add a clear review note of at least 8 characters first.');
      return;
    }
    if (definition.action === 'approve_for_activation' && showOpening) {
      try {
        if (!form) throw new Error('Reload the application before reviewing this shop.');
        const consent = readOpeningChecks(form, firstOpening);
        const outcome = consent
          ? 'Automatic opening is selected. When a Super Admin publishes the first approved product, the shop will open for orders if all checks pass.'
          : 'Manual opening is selected. This approves the application only. Orders will stay off until you turn them on.';
        setSelected({ ...definition, firstOpening: consent,
          description: (numberOnly ? 'Confirm that you checked the maker’s ID number. ' : '') + outcome });
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : 'Check the shop opening details.');
      }
      return;
    }
    setSelected(definition);
  }

  async function submit() {
    if (!selected) return;
    if (!catalog.canSubmit || !catalog.config || !formRef.current) {
      setError(catalog.message || 'Form configuration is unavailable.'); return;
    }
    setPending(true);
    setError('');
    try {
      if (selected.firstOpening && (!firstOpening ||
        JSON.stringify(readOpeningChecks(formRef.current, firstOpening)) !== JSON.stringify(selected.firstOpening))) {
        throw new Error('The shop details changed. Review the opening checks again.');
      }
      const configured = readConfiguredSubmission(formRef.current, catalog.config, BASE_KEYS);
      const payload = {
        action: selected.action, reason, payoutAccountReference, settlementTermsReference,
        ...(selected.firstOpening ? { firstOpening: selected.firstOpening } : {}),
        ...(numberOnly && ['approve_for_activation','review_maker_number'].includes(selected.action) ? { managedIdentityDetailId } : {}),
        ...(registrationVersion !== undefined && (selected.action.startsWith('approve') || selected.action === 'review_maker_number')
          ? { expectedRegistrationVersion: registrationVersion } : {}),
        ...(canApproveWithFixes && ['approve','approve_fix_before_payout'].includes(selected.action)
          ? { expectedProblemReviews: documentProblems.map(problem=>problem.reviewId) } : {}),
        ...configuredJsonPayload(catalog.config, configured.answers, BASE_KEYS),
      };
      const currentFingerprint = JSON.stringify(payload);
      if (fingerprint.current && fingerprint.current !== currentFingerprint) {
        throw new Error('This differs from the prior attempt. Check its outcome, then explicitly start a new attempt.');
      }
      const requestId = getOrCreateSessionAttempt(attemptKey);
      setAttemptRevision((revision) => revision + 1);
      fingerprint.current = currentFingerprint;
      const response = await fetch(
        `/api/admin/seller-applications/${encodeURIComponent(sellerId)}/review`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, requestId }),
        },
      );
      const result = (await response.json().catch(() => null)) as { status?: unknown; error?: string; code?: string } | null;
      if (result?.code === 'stale_version') catalog.handleSubmissionResponse(response, result.code);
      if (!response.ok) throw new Error(result?.error || 'Review action failed.');
      const expectedStatus = { start_review: 'under_review', request_changes: 'needs_changes',
        approve_for_activation: 'approved_for_activation', review_maker_number: 'id_reviewed', approve: 'approved', approve_fix_before_payout:'approved', reject: 'rejected' }[selected.action];
      if (result?.status !== expectedStatus)
        throw new Error('The response could not confirm this review action. Retry the same attempt.');
      clearSessionAttempt(attemptKey);
      setAttemptRevision((revision) => revision + 1);
      fingerprint.current = null;
      setStartedFor(selected.action === 'start_review' ? sellerId : null);
      if (selected.action === 'start_review') progress?.confirm('under_review');
      if (selected.action === 'request_changes') progress?.confirm('needs_changes');
      setMessage(selected.action === 'review_maker_number' ? 'ID number checked. Selling and payouts have separate checks.' :
        selected.firstOpening ? 'Application approved. A Super Admin can now publish the first approved product. Orders will open if all checks pass.' :
        selected.action === 'request_changes' ? 'Review decision saved.' :
        selected.action === 'start_review' ? 'Review started. Check the documents and record the next decision.' : 'Review decision saved. Application approval and activation readiness remain separate.');
      setSelected(null);
      setReason('');
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Review action failed.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form ref={formRef} data-form-id={FORM_ID} className="space-y-4" onSubmit={(event) => event.preventDefault()}>
      <FormGuide formId={FORM_ID} />
      {registrationIntake && !canApproveRegistration && status === 'under_review' ?
        <p className="text-sm">Only a Super Admin can approve this registration.</p> : null}

      <output className="block text-sm font-medium" aria-live="polite">{pending ? 'Saving review decision…' : message}</output>
      {status === 'under_review' || loadingReview || numberOnly && applicationStage === 'active' ? (
        <div className="space-y-2">
          <label htmlFor="review-note" className="text-sm font-semibold">
            Review note
          </label>
          <Textarea
            id="review-note"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={1000}
            rows={5}
            placeholder="Record the documents checked and the reason for this decision."
          />
          <p className="text-xs text-muted-foreground">
            This note stays in the review history. {numberOnly && 'Check the government ID number above. Keep the number out of your note.'}
          </p>
          {documentProblems.length ? <ul className="space-y-2 rounded-lg border bg-white p-3 text-sm">
            {documentProblems.map(problem=><li key={problem.reviewId}>
              <strong>{payoutFixDocumentNames[problem.kind].en} · {problem.neededBefore==='approval'?'Needed before approval':'Needed before first payout'}</strong>
              <p className="wrap-anywhere">{problem.note}</p>
            </li>)}
          </ul> : null}
          {registrationIntake && participationRoute !== 'managed_maker' ? <p className="text-xs text-muted-foreground">
            After approval the seller can add products. Outstanding payout checks still need review before money can be sent.
          </p> : participationRoute !== 'managed_maker' ? <><label htmlFor="payout-account-reference" className="block text-sm font-semibold">
            Verified receiving-account reference
          </label>
          <input
            id="payout-account-reference"
            value={payoutAccountReference}
            onChange={(event) => setPayoutAccountReference(event.target.value)}
            maxLength={200}
            className="min-h-11 w-full rounded-md border bg-background px-3 text-sm"
            placeholder="Internal verification record reference"
          />
          <label htmlFor="settlement-terms-reference" className="block text-sm font-semibold">
            Written payout method and settlement schedule reference
          </label>
          <input
            id="settlement-terms-reference"
            value={settlementTermsReference}
            onChange={(event) => setSettlementTermsReference(event.target.value)}
            maxLength={200}
            className="min-h-11 w-full rounded-md border bg-background px-3 text-sm"
            placeholder="Signed agreement or approved record reference"
          />
          <p className="text-xs text-muted-foreground">
            The settlement-terms reference is required for approval. New applications may add bank details later in their dashboard; leave the receiving-account reference empty until verified. Payouts remain blocked. Older applications retain their recorded evidence requirements. Do not enter full bank credentials here.
          </p>
          </> : showOpening ? <OpeningChecks
            key={[sellerId, registrationVersion, managedIdentityDetailId, firstOpening?.scopeDigest, firstOpening?.approvalId].join(':')}
            review={firstOpening} pending={pending} onChange={() => setError('')} />
            : <p className="text-xs text-muted-foreground">Before this maker can start selling, check the agreement, who sells and issues invoices, and how the maker will be paid.</p>}
        </div>
      ) : null}

      {catalog.config ? <ConfiguredFields config={catalog.config} baseKeys={BASE_KEYS} /> : null}
      {catalog.message ? <p role="alert" className="text-sm text-destructive">{catalog.message}</p> : null}
      {attemptPresent ? <p className="text-xs text-muted-foreground">
        A prior review attempt may have succeeded. Retry only the same action and answers, or check its outcome before starting a new attempt.
      </p> : null}
      {attemptPresent ? <Button type="button" variant="outline" disabled={pending}
        onClick={async () => { if ((await askBeforeChange('A prior review may have succeeded. Check its outcome first. Start a new request reference?'))) {
          clearSessionAttempt(attemptKey); fingerprint.current = null; setAttemptRevision((revision) => revision + 1); setError('');
          if (catalog.status === 'stale') catalog.refresh();
        } }}>Start a new attempt</Button> : null}

      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-[#14213D] p-3 text-white">
        {loadingReview ? <>
          <output>Checking the latest documents before you decide. If they do not appear, reload the review.</output>
          <Button type="button" variant="outline" className="min-h-11 text-[#14213D]" onClick={async () => {
            if (await askBeforeChange(
              'Your review has started. Reloading will show the latest documents. Unsaved notes and changes on this page will be lost.',
              'Reload review',
            )) window.location.reload();
          }}>Check again</Button>
        </> : available.map((definition) => {
          const Icon = definition.icon;
          return (
            <Button
              key={definition.action}
              type="button"
              variant={definition.variant}
              className={'h-auto min-h-11 max-w-full whitespace-normal text-left ' +
                (definition.variant === 'outline' ? 'border-white/35 bg-white text-[#14213D] hover:bg-white/90' :
                  definition.variant === 'destructive' ? 'border border-white/35 bg-transparent text-white hover:bg-white/15' :
                    'bg-[#A8232E] text-white hover:bg-[#8e1d28]')}
              disabled={pending || !catalog.canSubmit}
              onClick={event => prepare(definition, event.currentTarget.closest('form'))}
            >
              <Icon />
              {definition.label}
            </Button>
          );
        })}
      </div>

      <AlertDialog open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{selected?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {selected?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={selected?.variant === 'destructive' ? 'destructive' : 'default'}
              disabled={pending || !catalog.canSubmit}
              onClick={submit}
            >
              {pending ? 'Saving…' : selected?.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
