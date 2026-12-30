import {
  proofWriteStatus,
  type SellerProofBindings,
} from '../sellers/proof-storage';

export function conversionStorageReady(
  storage: SellerProofBindings | undefined,
): storage is SellerProofBindings & { MEDIA: R2Bucket } {
  return (
    !!storage &&
    typeof storage.MEDIA?.get === 'function' &&
    typeof storage.MEDIA?.put === 'function' &&
    proofWriteStatus(storage) === 'encrypted'
  );
}
