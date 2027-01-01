'use client';
import { useState } from 'react';
import { SellingShare } from './selling-share';
import { sellingConsent } from '@/lib/sellers/selling-consent';
import {
  companyDetails,
  companyPanDisplay,
} from '@/lib/content/company-details';
import {
  governmentIdLabel,
  makerIdNumberTypes,
  MANAGED_MAKER_AGREEMENT_VERSION,
  managedMakerAgreementTerms,
} from '@/lib/sellers/managed-identity';
import type { ManagedMakerApplicationTerms } from '@/lib/db/repositories/managed-maker-details';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function CompanySellingIdentity({
  terms,
  forStaff = false,
}: {
  forStaff?: boolean;
  terms: ManagedMakerApplicationTerms;
}) {
  return (
    <div className="space-y-2 rounded-lg border bg-secondary/30 p-4 text-sm">
      <p className="font-semibold">
        Company selling account: {terms.account.storeName}
      </p>
      <p>
        {companyDetails.legalName} · Registration{' '}
        {companyDetails.registrationNumber} · Company PAN: {companyPanDisplay}
      </p>
      <p>
        Contact: {terms.account.contactEmail}
        {terms.account.contactPhone ? ` · ${terms.account.contactPhone}` : ''}
      </p>
      <p>Company return address: {terms.account.returnAddress}</p>
      {forStaff ? <p>Super Admin manages this company account. The maker has a separate personal account.</p> : <p>
        Super Admin manages this company account. Enter your own details below.
        You keep your maker account.
      </p>}
    </div>
  );
}
export function ManagedMakerIdentityFields({
  includeUploads = false,
  requireBankEvidence = false,
  deferBank = false,
}: {
  includeUploads?: boolean;
  requireBankEvidence?: boolean;
  deferBank?: boolean;
}) {
  const [type, setType] = useState('');
  return (
    <fieldset className="grid gap-4 sm:grid-cols-2">
      <legend className="mb-3 font-semibold">Private maker identity</legend>
      <div className="space-y-2">
        <Label htmlFor="governmentIdType">Government-issued ID type *</Label>
        <select
          id="governmentIdType"
          name="governmentIdType"
          required
          value={type}
          onChange={(event) => setType(event.target.value)}
          className="h-10 w-full rounded-lg border bg-background px-3"
        >
          <option value="">Choose a government-issued ID</option>
          {makerIdNumberTypes.map(value => <option key={value} value={value}>{governmentIdLabel(value)}</option>)}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="governmentIdDescription">
          {governmentIdLabel(type)} *
        </Label>
        <Input
          key={type}
          id="governmentIdDescription"
          name="governmentIdDescription"
          required
          pattern={'.*\\S.*'}
          maxLength={200}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="personalPan">Personal PAN (optional)</Label>
        <Input
          id="personalPan"
          name="personalPan"
          inputMode="numeric"
          pattern="[0-9]{9}"
          maxLength={9}
        />
        <p className="text-xs text-muted-foreground">
          You can add your 9-digit personal PAN later under Documents &amp; agreement.
        </p>
      </div>
      {includeUploads ? (
        <>
          <div className="space-y-2">
            <Label htmlFor="representativeIdentity">
              Government ID document (optional)
            </Label>
            <Input
              type="file"
              id="representativeIdentity"
              name="representativeIdentity"
              accept="application/pdf,image/jpeg,image/png"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="personalPanCertificate">
              Personal PAN certificate (optional)
            </Label>
            <Input
              type="file"
              id="personalPanCertificate"
              name="personalPanCertificate"
              accept="application/pdf,image/jpeg,image/png"
            />
          </div>
          {requireBankEvidence && !deferBank ? <div className="space-y-2"><Label htmlFor="bankVerification">Bank evidence showing beneficiary and account *</Label><Input type="file" id="bankVerification" name="bankVerification" required accept="application/pdf,image/jpeg,image/png"/></div> : null}
        </>
      ) : null}
      <p className="text-xs text-muted-foreground sm:col-span-2">
        Identity documents and personal PAN stay private and are reviewed by
        Super Admin. PDF, JPG or PNG; up to 5 MB each.
      </p>
    </fieldset>
  );
}
export function ManagedMakerAgreementFields({
  terms,
  optional = false,
  collapseTerms = false,
  onAcceptedChange,
}: {
  terms: ManagedMakerApplicationTerms;
  optional?: boolean;
  collapseTerms?: boolean;
  onAcceptedChange?: (checked: boolean) => void;
}) {
  const agreementDetails = <>
      <p className="text-sm">Version: {terms.version ?? MANAGED_MAKER_AGREEMENT_VERSION}</p>
      <ol className="list-decimal space-y-3 pl-5 text-sm leading-6">
        {managedMakerAgreementTerms(terms.platformRetentionBps, terms.version).map((term) => (
          <li key={term}>{term}</li>
        ))}
      </ol>
      <a
        href="/prohibited-products"
        target="_blank"
        rel="noreferrer"
        className="text-sm underline"
      >
        Prohibited &amp; Restricted Products Policy
      </a>
  </>;
  return (
    <fieldset className="space-y-4 rounded-lg border p-4">
      <legend className="px-2 font-semibold">
        Managed Supplier/Maker Agreement
      </legend>
      <SellingShare retentionBps={terms.platformRetentionBps}/>
      {collapseTerms ? <details className="space-y-4">
        <summary className="cursor-pointer text-sm font-medium">Read the full agreement</summary>
        {agreementDetails}
      </details> : agreementDetails}
      <input
        type="hidden"
        name="managedAgreementVersion"
        value={terms.version ?? MANAGED_MAKER_AGREEMENT_VERSION}
      />
      <input
        type="hidden"
        name="managedAgreementContext"
        value={terms.context}
      />
      <div className="flex items-start gap-3">
        <Checkbox
          id="managedAgreementAccepted"
          className="mt-1 shrink-0"
          name="managedAgreementAccepted"
          value="yes"
          required={!optional}
          onCheckedChange={onAcceptedChange}
        />
        <Label
          htmlFor="managedAgreementAccepted"
          className="text-sm font-normal leading-6"
        >
          {sellingConsent(companyDetails.legalName, terms.platformRetentionBps)}{optional ? ' You may review and accept this later from your dashboard.' : ' *'}
        </Label>
      </div>
    </fieldset>
  );
}
