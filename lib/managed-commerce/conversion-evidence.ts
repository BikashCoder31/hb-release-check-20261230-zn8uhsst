import { conversionStorageReady } from './conversion-storage';
import { validateSellerDocumentContent } from '../documents/document-content';
import { validateSellerDocument } from '../sellers/application';
import { registrationFileKinds } from '../sellers/registration-intake';
import {
  getSellerProof,
  putSellerProof,
  sellerProofId,
  type SellerProofBindings,
} from '../sellers/proof-storage';
import { liveDigest } from './live-activation-support';
import { UpgradeConflict } from './upgrade-fees';

type Details = {
  registrationAuthority: string;
  registrationNumber: string;
  taxMode: 'PAN' | 'BOTH';
  taxRegistrationNumber: string;
};
type Field = Exclude<
  keyof typeof registrationFileKinds,
  'personalPanCertificate'
>;
type Attachment = {
  id: string;
  field: Field;
  mime: string;
  size: number;
  at: number;
};
// Only server-created opaque handles go in command history. Registration details
// live inside the authenticated, encrypted business certificate, never in notes.
export type EvidenceRecord = {
  files: Attachment[];
  stage: 'waiting' | 'verified' | 'redo';
  note: string;
  submittedAt: number;
  reviewedAt: number | null;
  reviewedBy: string | null;
  source: string;
};
export type EvidencePanel = {
  stage: EvidenceRecord['stage'] | 'needed' | 'blocked';
  details: Details | null;
  files: Field[];
  note: string;
  canUpload: boolean;
  hasSubmission: boolean;
  needsIdentity: boolean;
};
export type CheckedBusiness = { details: Details; record: EvidenceRecord };
const blocked =
  'Private files are unavailable. Ask support to check storage. Your shop stays the same.';
const path = (sellerId: string, id: string) =>
  'private/seller-documents/' + sellerId + '/' + id;

function fields(mode: Details['taxMode'], identity: boolean) {
  const result: Field[] = ['businessRegistration', 'panCertificate'];
  if (mode === 'BOTH') result.push('vatCertificate');
  if (identity) result.push('representativeIdentity');
  return result;
}

export async function readAttachment(
  storage: SellerProofBindings,
  sellerId: string,
  file: Attachment,
) {
  if (!storage.MEDIA || !/^[\w-]{22}-hbproof1$/.test(file.id))
    throw new UpgradeConflict(blocked);
  const object = await getSellerProof(
    storage,
    storage.MEDIA,
    path(sellerId, file.id),
    file.mime,
  ).catch(() => {
    throw new UpgradeConflict(blocked);
  });
  if (
    !object ||
    !(object.body instanceof Uint8Array) ||
    object.size !== file.size ||
    object.customMetadata?.sellerId !== sellerId ||
    object.customMetadata?.conversionField !== file.field
  )
    throw new UpgradeConflict(blocked);
  return { bytes: object.body, details: object.customMetadata.business };
}

export async function conversionEvidence(
  storage: SellerProofBindings | undefined,
  sellerId: string,
  record: EvidenceRecord | null,
  needsIdentity: boolean,
  canUpload: boolean,
) {
  const view: EvidencePanel = {
    stage: 'blocked',
    details: null,
    files: [],
    note: blocked,
    canUpload: false,
    needsIdentity,
    hasSubmission: !!record,
  };
  if (!conversionStorageReady(storage)) return view;
  try {
    if (record) {
      const registration = record.files.find(
        (f) => f.field === 'businessRegistration',
      );
      if (!registration) return view;
      const { details } = await readAttachment(storage, sellerId, registration);
      const saved = JSON.parse(details) as Details;
      const required = fields(saved.taxMode, needsIdentity);
      if (required.join(',') !== record.files.map((f) => f.field).join(','))
        return view;
      // Even a paid or scheduled approval stops showing payment instructions
      // if one of its authenticated originals is no longer readable.
      if (record.stage === 'verified')
        for (const file of record.files)
          if (file !== registration)
            await readAttachment(storage, sellerId, file);
      view.files = required;
      view.details = saved;
    }
    view.stage = record?.stage ?? 'needed';
    view.note = record?.note ?? '';
    view.canUpload = canUpload && view.stage !== 'waiting';
  } catch {
    /* No fallback to plaintext or earlier versions. */
  }
  return view;
}

export async function verifyStoredEvidence(
  storage: SellerProofBindings | undefined,
  sellerId: string,
  record: EvidenceRecord,
) {
  if (!storage) throw new UpgradeConflict(blocked);
  for (const file of record.files)
    await readAttachment(storage, sellerId, file);
}

function text(data: FormData, key: string, max: number) {
  const value = data.get(key);
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[<>\p{Cc}]/u.test(value)
  )
    throw new RangeError(
      'Check the registration office, registration number and PAN.',
    );
  return value.trim();
}
export async function prepareEvidence(data: FormData) {
  const taxMode = data.get('taxMode');
  if (taxMode !== 'PAN' && taxMode !== 'BOTH')
    throw new RangeError('Choose business PAN or business PAN with VAT.');
  const details: Details = {
    registrationAuthority: text(data, 'registrationAuthority', 160),
    registrationNumber: text(data, 'registrationNumber', 80),
    taxMode,
    taxRegistrationNumber: text(data, 'taxRegistrationNumber', 9),
  };
  if (!/^\d{9}$/.test(details.taxRegistrationNumber))
    throw new RangeError('Enter the 9 digits of the business PAN.');
  const keys = [
    'key',
    'revision',
    'requestId',
    ...Object.keys(details),
    ...fields(taxMode, true),
  ];
  for (const key of data.keys())
    if (!keys.includes(key) || data.getAll(key).length !== 1)
      throw new RangeError(
        'Use each field once. Only send the files listed here.',
      );
  const uploads = new Map<Field, File>();
  const hashes: Record<string, string> = {};
  for (const field of fields(taxMode, true)) {
    const file = data.get(field);
    if (file === null || (file instanceof File && !file.name && !file.size))
      continue;
    if (!(file instanceof File))
      throw new RangeError('Choose a PDF, JPG or PNG file.');
    const issue =
      validateSellerDocument(file) ??
      (await validateSellerDocumentContent(file));
    if (issue) throw new RangeError(issue);
    uploads.set(field, file);
    hashes[field] = await liveDigest([
      file.type,
      ...new Uint8Array(
        await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
      ),
    ]);
  }
  return {
    command: {
      key: data.get('key'),
      revision: data.get('revision') === '' ? null : data.get('revision'),
      requestId: data.get('requestId'),
      details,
      hashes,
    },
    async store(
      db: D1Database,
      storage: SellerProofBindings,
      sellerId: string,
      owner: string,
      now: number,
      source: string,
      needsIdentity: boolean,
      prior: EvidenceRecord | null,
    ): Promise<EvidenceRecord> {
      if (!conversionStorageReady(storage)) throw new UpgradeConflict(blocked);
      if (!needsIdentity && uploads.has('representativeIdentity'))
        throw new RangeError(
          'Use Documents and agreement to change a saved ID.',
        );
      const required = fields(taxMode, needsIdentity);
      const previous = (field: Field) =>
        prior?.files.find((file) => file.field === field);
      if (required.some((field) => !uploads.has(field) && !previous(field)))
        throw new RangeError(
          'Add the registration and business PAN files, VAT if registered, and any missing ID.',
        );
      const files: Attachment[] = [];
      for (const field of required) {
        const original = previous(field);
        if (
          original &&
          !uploads.has(field) &&
          field !== 'businessRegistration'
        ) {
          await readAttachment(storage, sellerId, original);
          files.push(original);
          continue;
        }
        const upload = uploads.get(field);
        const bytes = upload
          ? await upload.arrayBuffer()
          : new Uint8Array(
              (await readAttachment(storage, sellerId, original!)).bytes,
            ).buffer;
        const mime = upload?.type ?? original!.mime;
        const id = sellerProofId(storage, crypto.randomUUID());
        // Inventory uncertain writes for reconciliation. Never overwrite or remove
        // an existing original after a late conflict or interrupted response.
        await db
          .prepare(
            "INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,next_json,created_at) VALUES(?,?,'seller.document.upload_started','seller_document',?,?,?)",
          )
          .bind(
            crypto.randomUUID(),
            owner,
            id,
            JSON.stringify({
              sellerId,
              mode: 'conversion',
              objectKey: path(sellerId, id),
            }),
            now,
          )
          .run();
        await putSellerProof(
          storage,
          storage.MEDIA,
          path(sellerId, id),
          bytes,
          {
            httpMetadata: { contentType: mime },
            customMetadata: {
              sellerId,
              conversionField: field,
              ...(field === 'businessRegistration'
                ? { business: JSON.stringify(details) }
                : {}),
            },
          },
          true,
        );
        files.push({ id, field, mime, size: bytes.byteLength, at: now });
      }
      return {
        files,
        stage: 'waiting',
        note: '',
        submittedAt: now,
        reviewedAt: null,
        reviewedBy: null,
        source,
      };
    },
  };
}

export function evidenceDocument(sellerId: string, file: Attachment) {
  const extension =
    file.mime === 'application/pdf'
      ? 'pdf'
      : file.mime === 'image/png'
        ? 'png'
        : 'jpg';
  return {
    id: file.id,
    kind: registrationFileKinds[file.field],
    objectKey: path(sellerId, file.id),
    mimeType: file.mime,
    sizeBytes: file.size,
    originalName: file.field + '.' + extension,
  };
}
