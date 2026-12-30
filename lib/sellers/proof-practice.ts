import { Buffer } from 'node:buffer';
import { checkedProof, writeCheckedProofCopy } from './proof-current';
import {
  getRestoredProof,
  getSellerProof,
  proofRecoverySetup,
  recoverySamplesMatch,
  verifyProofRecovery,
} from './proof-storage';

type Sample = {
  bytes: Uint8Array<ArrayBuffer>;
  customMetadata: Record<string, string>;
};
const failed = () => new Error('Document practice could not finish.');

// Only the three storage calls made by the document readers and copy writer.
// No caller may supply an object, key, account, database or storage binding.
function memoryBucket(files: Map<string, Sample>) {
  return {
    async head(key: string) {
      return files.get(key) ?? null;
    },
    async get(key: string) {
      const file = files.get(key);
      return file
        ? {
            key,
            size: file.bytes.length,
            customMetadata: { ...file.customMetadata },
            body: new Response(file.bytes.slice()).body,
          }
        : null;
    },
    async put(key: string, bytes: Uint8Array, options: R2PutOptions) {
      const { onlyIf, customMetadata, httpMetadata } = options;
      if (
        !onlyIf ||
        !('etagDoesNotMatch' in onlyIf) ||
        onlyIf.etagDoesNotMatch !== '*' ||
        files.has(key) ||
        !customMetadata?.hbproofkey ||
        Object.keys(customMetadata).length !== 1 ||
        !httpMetadata ||
        !('contentType' in httpMetadata) ||
        httpMetadata.contentType !== 'application/octet-stream'
      )
        throw failed();
      files.set(key, {
        bytes: bytes.slice(),
        customMetadata: { ...customMetadata },
      });
      return { key };
    },
  } as unknown as R2Bucket;
}

const makeKey = (id: string) => ({
  id,
  key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    'base64url',
  ),
});

/** Local exercise only. A successful run cannot issue a real recovery receipt. */
export async function practiceProofRecovery() {
  const mime = 'application/pdf';
  const original = 'private/seller-documents/practice/' + crypto.randomUUID();
  const bytes = new TextEncoder().encode(
    'Example seller document for local practice.',
  );
  const customMetadata = { submittedPayout: 'Example payment details' };
  const files = new Map<string, Sample>([
    [original, { bytes: bytes.slice(), customMetadata }],
  ]);
  const bucket = memoryBucket(files);
  const first = makeKey('first'),
    current = makeKey('current');
  const keys = (active: string, entries: (typeof first)[]) => ({
    MEDIA: bucket,
    HASTABAZAAR_PRIVATE_MEDIA_KEYS: JSON.stringify({ active, keys: entries }),
    HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS: JSON.stringify({
      active,
      keys: [...entries].reverse(),
    }),
  });
  const initial = keys(first.id, [first]);
  const file = await checkedProof(
    await getSellerProof(initial, bucket, original, mime),
    original,
    mime,
  );
  const older = await writeCheckedProofCopy(
    initial,
    bucket,
    original,
    mime,
    crypto.randomUUID(),
    file,
  );

  // Rotate, retain the old entry and restore an independent snapshot of the
  // stored bytes and their storage metadata before making a new copy.
  const rotated = keys(current.id, [current, first]);
  const checks = await verifyProofRecovery(rotated);
  if (!(await recoverySamplesMatch(rotated, checks))) throw failed();
  const snapshot = structuredClone(files);
  const restored = memoryBucket(snapshot);
  const recovered = await checkedProof(
    await getRestoredProof(rotated, restored, older, mime),
    original,
    mime,
  );
  if (
    recovered.digest !== file.digest ||
    recovered.metadata.submittedPayout !== customMetadata.submittedPayout
  )
    throw failed();
  const latest = await writeCheckedProofCopy(
    rotated,
    bucket,
    original,
    mime,
    crypto.randomUUID(),
    recovered,
  );
  if (
    files.get(latest)?.customMetadata.hbproofkey !== current.id ||
    !Buffer.from(files.get(original)!.bytes).equals(bytes)
  )
    throw failed();
  for (const target of [older, latest]) {
    const stored = Buffer.from(files.get(target)!.bytes);
    if (
      stored.includes(bytes) ||
      stored.includes(customMetadata.submittedPayout)
    )
      throw failed();
  }

  const incomplete = {
    ...rotated,
    HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS: keys(current.id, [current])
      .HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS,
  };
  if (proofRecoverySetup(incomplete).ready) throw failed();
  const refused = async (bindings: typeof rotated) =>
    getRestoredProof(bindings, restored, older, mime).then(
      () => false,
      () => true,
    );
  if (!(await refused(incomplete))) throw failed();
  snapshot.get(older)!.bytes[0] ^= 1;
  if (!(await refused(rotated))) throw failed();
  return { practicePassed: true };
}
