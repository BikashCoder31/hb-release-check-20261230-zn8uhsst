'use client';

import { useState, type SyntheticEvent } from 'react';
import type { ConversionPanel } from '@/lib/managed-commerce/conversion';

type Evidence = NonNullable<ConversionPanel['evidence']>;
type Save = (event: SyntheticEvent<HTMLFormElement>) => Promise<void>;
const labels = {
  businessRegistration: 'Business registration certificate',
  panCertificate: 'Business PAN certificate',
  vatCertificate: 'VAT certificate',
  representativeIdentity: 'Government ID',
};
type Proof = keyof typeof labels;
const button =
  'min-h-11 rounded-lg border px-4 py-2 font-semibold disabled:opacity-60';
const main = button + ' bg-primary text-primary-foreground';
const field =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border bg-background p-2';

function Upload({
  evidence,
  busy,
  save,
}: {
  evidence: Evidence;
  busy: boolean;
  save: Save;
}) {
  const { details, files, needsIdentity } = evidence;
  const [taxMode, setTaxMode] = useState<string>(details?.taxMode ?? '');
  const required: Proof[] = ['businessRegistration', 'panCertificate'];
  if (taxMode === 'BOTH') required.push('vatCertificate');
  if (needsIdentity) required.push('representativeIdentity');
  return (
    <form
      data-form-id="seller.conversion-evidence"
      method="post"
      encType="multipart/form-data"
      autoComplete="off"
      onSubmit={save}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <legend className="font-semibold">Business documents</legend>
        <p>
          Enter the details on your certificates. We’ll use your saved{' '}
          {needsIdentity ? 'bank details' : 'ID and bank details'}. Only you can
          send the files. A Super Admin will check them before you sign.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="min-w-0">
            Office that registered the business
            <input
              className={field}
              name="registrationAuthority"
              defaultValue={details?.registrationAuthority}
              required
              maxLength={160}
            />
          </label>
          <label className="min-w-0">
            Registration number
            <input
              className={field}
              name="registrationNumber"
              defaultValue={details?.registrationNumber}
              required
              maxLength={80}
            />
          </label>
          <label className="min-w-0">
            Business PAN · 9 digits
            <input
              className={field}
              name="taxRegistrationNumber"
              inputMode="numeric"
              pattern="[0-9]{9}"
              maxLength={9}
              defaultValue={details?.taxRegistrationNumber}
              required
            />
          </label>
          <label className="min-w-0">
            Is the business registered for VAT?
            <select
              className={field}
              name="taxMode"
              required
              value={taxMode}
              onChange={(event) => setTaxMode(event.target.value)}
            >
              <option value="">Choose an answer</option>
              <option value="PAN">No, PAN only</option>
              <option value="BOTH">Yes, PAN and VAT</option>
            </select>
          </label>
        </div>
        <p>Use a clear PDF, JPG or PNG. Each file can be up to 5 MB.</p>
        {needsIdentity && (
          <p>
            We also need a copy of the signer’s ID to check who can sign for
            this business.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {required.map((name) => {
            const saved = files.includes(name);
            return (
              <label key={name} className="min-w-0">
                {labels[name]}
                {saved && (
                  <span className="block text-muted-foreground">
                    Saved. Choose a file only to replace it.
                  </span>
                )}
                <input
                  type="file"
                  className={field}
                  name={name}
                  required={!saved}
                  accept="application/pdf,image/jpeg,image/png"
                />
              </label>
            );
          })}
        </div>
        <button className={main} type="submit" value="uploadEvidence">
          {details ? 'Send corrected documents' : 'Send documents for review'}
        </button>
      </fieldset>
    </form>
  );
}

function EvidenceReview({
  evidence,
  actor,
  sellerId,
  revision,
  busy,
  enabled,
  save,
}: {
  evidence: Evidence;
  actor: string;
  sellerId: string;
  revision: string;
  busy: boolean;
  enabled: boolean;
  save: Save;
}) {
  const [downloaded, setDownloaded] = useState<Proof[]>([]);
  const [pending, setPending] = useState<Proof | null>(null);
  const [error, setError] = useState('');
  const [verified, setVerified] = useState(false);
  const ready =
    evidence.files.length > 0 &&
    evidence.files.every((file) => downloaded.includes(file));
  async function download(file: Proof) {
    if (pending || busy) return;
    setError('');
    setPending(file);
    try {
      const response = await fetch(
        '/api/admin/managed-program/' +
          encodeURIComponent(sellerId) +
          '/conversion/evidence?' +
          new URLSearchParams({ file, revision }),
        {
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'error',
          headers: {
            'x-hastabazaar-shop': sellerId,
            'x-hastabazaar-actor': actor,
          },
        },
      );
      if (!response.ok) {
        const problem = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(
          problem?.error ?? 'Reopen this shop and try the document again.',
        );
      }
      const blob = await response.blob();
      const extension = {
        'application/pdf': 'pdf',
        'image/jpeg': 'jpg',
        'image/png': 'png',
      }[blob.type];
      if (!blob.size || !extension)
        throw new Error('Ask the maker to check this file.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file + '.' + extension;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded((files) =>
        files.includes(file) ? files : [...files, file],
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not get this file. Try again.',
      );
    } finally {
      setPending(null);
    }
  }
  const downloads = (
    <>
      <p>
        Download and check each file on a private device. We record who opens
        it.
      </p>
      <div className="flex flex-wrap gap-2">
        {evidence.files.map((file) => (
          <button
            key={file}
            type="button"
            disabled={busy || !!pending}
            className={button}
            onClick={() => void download(file)}
          >
            Download {labels[file]}
            {downloaded.includes(file) && ' again'}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
  if (evidence.stage === 'verified')
    return (
      <details className="space-y-3">
        <summary className="cursor-pointer underline">
          Check verified files
        </summary>
        {downloads}
      </details>
    );
  return (
    <form data-form-id="staff.conversion" onSubmit={save} className="space-y-3">
      {downloads}
      <label className="block">
        Note for the maker · at least 8 characters, no private numbers
        <input
          className={field}
          required
          minLength={8}
          maxLength={500}
          name="note"
        />
      </label>
      {enabled && (
        <label className="block">
          <input
            type="checkbox"
            name="verified"
            disabled={!ready || busy}
            checked={verified}
            onChange={(e) => setVerified(e.target.checked)}
          />{' '}
          I checked each file, the business PAN, VAT if needed and the right to
          sign. The owner or business matches the ID and the verified bank
          account.
        </label>
      )}
      <output className="block">
        {!enabled
          ? 'Super Admin paused document checks. You can still ask for changes.'
          : !ready
            ? 'Download each file before you confirm the checks.'
            : 'After you verify the documents, the maker can sign. The shop stays as it is.'}
      </output>
      <div className="flex flex-wrap gap-2">
        {enabled && (
          <button
            type="submit"
            className={main}
            value="verifyEvidence"
            disabled={!ready || !verified || busy || !!pending}
          >
            Verify documents
          </button>
        )}
        <button
          className={button}
          type="submit"
          value="redoEvidence"
          disabled={busy || !!pending}
        >
          Ask for document changes
        </button>
      </div>
    </form>
  );
}

export function ConversionEvidence({
  panel,
  actor,
  sellerId,
  owner,
  editing,
  setEditing,
  busy,
  save,
}: {
  panel: ConversionPanel;
  actor: string;
  sellerId: string;
  owner: boolean;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  busy: boolean;
  save: Save;
}) {
  const evidence = panel.evidence;
  if (!evidence) return null;
  const { details, stage, canUpload, note } = evidence;
  const upload = owner && canUpload && (
    <Upload evidence={evidence} busy={busy} save={save} />
  );
  return (
    <div className="min-w-0 space-y-3 border-y py-3">
      {stage === 'waiting' && (
        <output className="block font-semibold">
          {owner
            ? 'Documents sent. Wait for a Super Admin to check them before you sign.'
            : 'Check business documents'}
        </output>
      )}
      {stage === 'verified' && (
        <output className="block font-semibold">
          Business documents verified
        </output>
      )}
      {stage === 'redo' && (
        <output className="block font-semibold">
          Please correct your documents
        </output>
      )}
      {note && note !== panel.note && !panel.issues.includes(note) && (
        <p>{note}</p>
      )}
      {details && !editing && (stage !== 'redo' || !upload) && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt>Office</dt>
          <dd>{details.registrationAuthority}</dd>
          <dt>Registration</dt>
          <dd>{details.registrationNumber}</dd>
          <dt>Business PAN</dt>
          <dd>{details.taxRegistrationNumber}</dd>
          <dt>VAT registered</dt>
          <dd>{details.taxMode === 'BOTH' ? 'Yes' : 'No'}</dd>
        </dl>
      )}
      {upload &&
        (stage === 'verified' ? (
          <>
            <button
              type="button"
              className="min-h-11 underline"
              disabled={busy}
              aria-expanded={editing}
              onClick={() => setEditing(!editing)}
            >
              {editing
                ? 'Discard edits and keep verified documents'
                : 'Correct a business document'}
            </button>
            {editing && upload}
          </>
        ) : (
          upload
        ))}
      {!owner &&
        (stage === 'waiting' || stage === 'verified') &&
        panel.revision &&
        details && (
          <EvidenceReview
            evidence={evidence}
            actor={actor}
            sellerId={sellerId}
            revision={panel.revision}
            enabled={panel.enabled}
            busy={busy}
            save={save}
          />
        )}
    </div>
  );
}
