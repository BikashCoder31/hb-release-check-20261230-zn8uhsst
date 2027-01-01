import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';
import { createHostedSessionForUser } from '../../lib/auth/hosted-session';
import { readControl } from '../../lib/control-centre/access';
import { saveControl } from '../../lib/control-centre/management';
import { proofInventory } from '../../lib/sellers/proof-maintenance';
import type { SellerProofBindings } from '../../lib/sellers/proof-storage';
import { origin, twoStepFixture } from './two-step-fixture';

export { origin };
export const previewOrigin = 'http://localhost:3018';
type Actor = 'person' | 'owner';
const viewer = { actor: 'person', seller: 'seller-user' };
Object.assign(globalThis, { proofViewer: viewer });
registerHooks({
  resolve(specifier, context, next) {
    const stubs: Record<string, string> = {
      '@/app/auth':
        'export async function getAuthenticatedUser(){return {userId:globalThis.proofViewer.actor==="person"?"login":"owner"}}; export const requireAuthenticatedUser=getAuthenticatedUser;',
      '@/lib/auth/seller-center':
        'export async function requireSellerCenterApi(){return {userId:globalThis.proofViewer.seller}}; export class SellerCenterAuthorizationError extends Error{}',
    };
    return stubs[specifier]
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]),
          shortCircuit: true,
        }
      : next(specifier, context);
  },
});
export const makeKey = (id: string) => ({
  id,
  key: Buffer.from(randomBytes(32)).toString('base64url'),
});
export async function proofFixture(local = false) {
  const f = await twoStepFixture('super_admin');
  const { sqlite, db, password } = f;
  const { bindings } = (
    globalThis as unknown as {
      twoStepFixture: {
        bindings: SellerProofBindings & {
          DB: D1Database;
          HASTABAZAAR_RELEASE_ID: string;
          HASTABAZAAR_LOCAL_INVOICE_TEST?: string;
        };
      };
    }
  ).twoStepFixture;
  bindings.HASTABAZAAR_RELEASE_ID = 'fixture-only';
  if (local) {
    bindings.APP_ORIGIN = previewOrigin;
    bindings.HASTABAZAAR_RUNTIME_ENV = 'local_staging';
    bindings.HASTABAZAAR_LOCAL_INVOICE_TEST = 'on';
  }
  sqlite.exec(`ALTER TABLE audit_logs ADD COLUMN command_key TEXT;
   ALTER TABLE staff_permission_profiles ADD COLUMN version INTEGER;
   ALTER TABLE staff_permission_profiles ADD COLUMN updated_by TEXT;
   ALTER TABLE staff_permission_profiles ADD COLUMN updated_at INTEGER;
   ALTER TABLE audit_logs ADD COLUMN command_digest TEXT;
   ALTER TABLE audit_logs ADD COLUMN command_result_json TEXT;
   CREATE UNIQUE INDEX command_once ON audit_logs(command_key);
   INSERT INTO user_credentials SELECT 'owner',password_hash,password_salt,1,1,1 FROM user_credentials WHERE user_id='person';
   INSERT INTO account_email_verifications VALUES ('owner','owner@local.hastabazaar.test',1);
   INSERT INTO users VALUES ('seller-user','selling','selling@local.hastabazaar.test','Synthetic seller','active',0);
   INSERT INTO user_roles VALUES ('seller-user','seller');
   ALTER TABLE seller_profiles ADD COLUMN user_id TEXT;
   INSERT INTO seller_profiles VALUES('shop','Synthetic shop','seller-user');
   CREATE TABLE seller_participation_profiles(seller_id TEXT,participation_route TEXT);
   CREATE TABLE managed_maker_application_details(seller_id TEXT);
   CREATE TABLE seller_route_transition_applications(seller_id TEXT,from_route TEXT);
   CREATE TABLE seller_documents(id TEXT PRIMARY KEY,seller_id TEXT,object_key TEXT,original_name TEXT,mime_type TEXT,size_bytes INTEGER,kind TEXT,uploaded_at INTEGER,status TEXT NOT NULL);`);
  const owner = await createHostedSessionForUser(db, 'owner', Date.now(), {
    securityKey: bindings.HASTABAZAAR_SECURITY_KEY!,
    initialized: true,
    passwordHash: sqlite
      .prepare(
        "SELECT password_hash FROM user_credentials WHERE user_id='owner'",
      )
      .get()!.password_hash as string,
  });
  const api = await import('../../app/api/admin/proof-maintenance/route');
  const staffApi =
    await import('../../app/api/admin/seller-documents/[id]/route');
  const sellerApi =
    await import('../../app/api/seller-applications/documents/[id]/route');
  const source = Buffer.from(
    'Synthetic submitted file for a memory-only test.',
  );
  const documentId = crypto.randomUUID(),
    original = 'private/seller-documents/shop/' + documentId;
  sqlite
    .prepare(
      "INSERT INTO seller_documents VALUES (?,'shop',?,'fake-private-name.pdf','application/pdf',?,'bank_verification',?,'verified')",
    )
    .run(documentId, original, source.length, Date.now());
  const metadata = { submittedPayout: 'synthetic-payout-details' };
  const files = new Map<
    string,
    { bytes: Buffer; customMetadata: Record<string, string> }
  >();
  files.set(original, { bytes: Buffer.from(source), customMetadata: metadata });
  const calls = {
    gets: [] as string[],
    afterGet: async (_key: string) => {},
    afterPut: async (_key: string) => {},
  };
  bindings.MEDIA = {
    async get(key: string) {
      calls.gets.push(key);
      await calls.afterGet(key);
      const file = files.get(key);
      return file
        ? {
            key,
            size: file.bytes.length,
            customMetadata: file.customMetadata,
            httpEtag: '"synthetic"',
            body: new Response(new Uint8Array(file.bytes)).body,
          }
        : null;
    },
    async head(key: string) {
      return files.get(key) ?? null;
    },
    async put(
      key: string,
      bytes: Uint8Array,
      opts: {
        customMetadata: Record<string, string>;
        onlyIf: { etagDoesNotMatch: string };
      },
    ) {
      assert.equal(opts.onlyIf.etagDoesNotMatch, '*');
      assert.equal(files.has(key), false);
      files.set(key, {
        bytes: Buffer.from(bytes),
        customMetadata: opts.customMetadata,
      });
      await calls.afterPut(key);
      return { key };
    },
  } as unknown as R2Bucket;
  const first = makeKey('old');
  function setKeys(...keys: ReturnType<typeof makeKey>[]) {
    bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS =
      bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS = JSON.stringify({
        active: keys[0].id,
        keys,
      });
  }
  setKeys(first);
  async function control(mode: 'on' | 'off', starts: number | null = null) {
    const key = 'proofMaintenance';
    const { setting } = await readControl(db, key);
    await saveControl(db, 'person', {
      key,
      revision: setting.revision,
      rule: { mode, shops: [], checks: [] },
      reason: 'Fixture change',
      starts,
      currentStart: setting.planned?.at ?? null,
    });
    const pending = sqlite
      .prepare(
        "SELECT value FROM marketplace_settings WHERE key='control-review:proofMaintenance'",
      )
      .get();
    if (pending) {
      const request = JSON.parse(pending.value as string);
      if (!request.closed)
        await saveControl(db, 'owner', {
          key,
          decision: 'approve',
          id: request.id,
          reason: 'Independent review',
        });
    }
  }
  const info = (actor: Actor = 'person') => proofInventory(db, bindings, actor);
  const practice = (
    actor: Actor,
    url = previewOrigin + '/api/admin/proof-maintenance',
    headers: Record<string, string> = {},
  ) => {
    viewer.actor = actor;
    return api.GET(
      new Request(url, {
        headers: { 'x-hastabazaar-actor': actor, ...headers },
      }),
    );
  };
  const submit = async (
    actor: Actor,
    body: object,
    headers: Record<string, string> = {},
  ) => {
    viewer.actor = actor;
    const cookie =
      'hastabazaar_session=' + (actor === 'owner' ? owner : f.token);
    f.accept(cookie);
    return api.POST(
      new Request(bindings.APP_ORIGIN + '/api/admin/proof-maintenance', {
        method: 'POST',
        headers: {
          origin: bindings.APP_ORIGIN!,
          cookie,
          'x-hastabazaar-actor': actor,
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
  };
  const command = async (action: string, id?: string) => {
    const data = await info();
    const document = id ? data.rows.find((row) => row.id === id) : data.rows[0];
    assert.ok(document);
    return {
      action,
      proposal: action === 'check' ? null : document.proposal,
      controlRevision: data.revision,
      documentId: action === 'check' ? '' : document.id,
      requestId: crypto.randomUUID(),
      password,
      confirmed: true,
    };
  };
  async function run(actor: Actor, action: string, status = 200) {
    const body = await command(action);
    const response = await submit(actor, body);
    assert.equal(
      response.status,
      status,
      action + ' ' + (await response.text()),
    );
    return body;
  }
  const open = async (as: 'owner' | 'seller' | 'outsider', id?: string) => {
    const params = Promise.resolve({
      id:
        id ??
        String(
          sqlite.prepare('SELECT id FROM seller_documents LIMIT 1').get()!.id,
        ),
    });
    viewer.actor = 'owner';
    viewer.seller = as === 'seller' ? 'seller-user' : 'other-user';
    return (as === 'owner' ? staffApi : sellerApi).GET(
      new Request(origin + '/private', {
        headers: { 'x-hastabazaar-actor': 'owner' },
      }),
      { params },
    );
  };
  return {
    ...f,
    dispose() {
      if (local) {
        bindings.APP_ORIGIN = origin;
        bindings.HASTABAZAAR_RUNTIME_ENV = 'test';
        delete bindings.HASTABAZAAR_LOCAL_INVOICE_TEST;
      }
      f.dispose();
    },
    practice,
    bindings,
    control,
    source,
    original,
    documentId,
    files,
    first,
    calls,
    setKeys,
    info,
    submit,
    run,
    open,
    command,
  };
}
