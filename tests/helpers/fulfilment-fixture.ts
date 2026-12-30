import { registerHooks } from 'node:module';
import type { SellerProofBindings } from '../../lib/sellers/proof-storage';
import './cancellation-fulfillment-fixture';

// Keep authenticated fixture identities local. The real Control Centre route,
// permissions, two separate decisions and source guards remain in the test.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/security/request')
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent(`
      export class SecurityRequestError extends Error{}
      export async function securityActor(){
       const id=globalThis.cancellationFulfillmentFixture.actor;
       return {actor:{id,authSubject:id,role:'super_admin',sessionHash:'fixture-session',raw:{accountId:id,userId:id}}};
      }
      export async function freshPassword(_db,_actor,password){
       if(password!=='isolated test')throw Error();
       return {hash:'fixture proof'};
      }
      export function liveActorGuards(){return []}`),
        shortCircuit: true,
      };
    if (specifier === 'cloudflare:workers')
      return {
        url:
          'data:text/javascript,' +
          encodeURIComponent(
            `export const env={get DB(){return globalThis.cancellationFulfillmentFixture.db},get MEDIA(){return globalThis.cancellationFulfillmentFixture.media?.MEDIA},get HASTABAZAAR_PRIVATE_MEDIA_KEYS(){return globalThis.cancellationFulfillmentFixture.media?.HASTABAZAAR_PRIVATE_MEDIA_KEYS},get HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS(){return globalThis.cancellationFulfillmentFixture.media?.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS},APP_ORIGIN:'http://localhost:3018',HASTABAZAAR_RUNTIME_ENV:'local_staging',NODE_ENV:'development'};`,
          ),
        shortCircuit: true,
      };
    return next(specifier, context);
  },
});

export function packingMedia() {
  const objects = new Map<
    string,
    { body: Uint8Array; customMetadata: Record<string, string> }
  >();
  const bucket = {
    head() {},
    async put(
      key: string,
      body: Uint8Array,
      options: { customMetadata: Record<string, string> },
    ) {
      objects.set(key, { body, customMetadata: options.customMetadata });
      return { key };
    },
    async get(key: string) {
      const o = objects.get(key)!;
      return {
        key,
        body: new Response(new Uint8Array(o.body)).body,
        size: o.body.length,
        customMetadata: o.customMetadata,
      };
    },
    async delete(key: string) {
      objects.delete(key);
    },
  } as unknown as R2Bucket;
  const ring = JSON.stringify({
    active: 'test',
    keys: [
      {
        id: 'test',
        key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          'base64url',
        ),
      },
    ],
  });
  const bindings: SellerProofBindings = {
    MEDIA: bucket,
    HASTABAZAAR_PRIVATE_MEDIA_KEYS: ring,
    HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS: ring,
  };

  return { objects, bucket, bindings };
}
