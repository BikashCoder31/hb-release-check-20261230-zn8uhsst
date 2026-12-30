import { registerHooks } from 'node:module';
import { PNG } from 'pngjs';
import { publishedOfferFixture } from './public-offer-fixture';
import { readControl } from '../../lib/control-centre/access';
import { saveControl } from '../../lib/control-centre/management';
import { recordTrafficEvent } from '../../lib/db/repositories/analytics';
import {
  listWishlist,
  setWishlistItem,
} from '../../lib/db/repositories/customers';

const picture = new PNG({ width: 4, height: 4 });
picture.data.fill(120);
const bytes = PNG.sync.write(picture);
export const state = {
  db: null as D1Database | null,
  actor: null as string | null,
  bucket: {
    async get() {
      return { body: Uint8Array.from(bytes), size: bytes.length };
    },
  },
};
Object.assign(globalThis, { shopFixture: state });
registerHooks({
  resolve(specifier, context, next) {
    const mocks: Record<string, string> = {
      'cloudflare:workers':
        'export const env={get DB(){return globalThis.shopFixture.db},get MEDIA(){return globalThis.shopFixture.bucket}};',
      '@/app/auth':
        "export const getAuthenticatedUser=async()=>globalThis.shopFixture.actor?{userId:globalThis.shopFixture.actor}:null;export const requireAuthenticatedUser=getAuthenticatedUser;export const signInPath=p=>'/login?return_to='+encodeURIComponent(p)",
      'next/navigation':
        "export const redirect=()=>{throw new Error('Unexpected redirect')}",
    };
    return mocks[specifier]
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier]),
          shortCircuit: true,
        }
      : next(specifier, context);
  },
});

export const origin = 'https://shop-confidence.test';
export const owner = { sellerId: 'registered', userId: 'registered-owner' };
export async function shopFixture() {
  const f = await publishedOfferFixture();
  const { db, sqlite, productId } = f;
  state.db = db;
  state.actor = 'customer';
  const wishlist = () => listWishlist(db, 'customer');
  const heart = (saved: boolean, now = Date.now()) =>
    setWishlistItem(db, { productId, userId: 'customer', saved, now });
  await heart(true, f.now + 100);
  async function set(
    key:
      | 'shopStories'
      | 'mediaZoom'
      | 'buyerCollections'
      | 'shopReports'
      | 'shopAnalytics',
    mode: 'on' | 'paused' | 'selected',
    shops: string[] = [],
    starts: number | null = null,
  ) {
    const { setting } = await readControl(db, key);
    await saveControl(db, 'reviewer', {
      key,
      rule: { mode, shops, checks: [] },
      reason: 'Check this option with a fictional shop.',
      revision: setting.revision,
      starts,
      currentStart: setting.planned?.at ?? null,
    });
  }
  async function activity(now: number) {
    const policy = {
      enabled: true,
      retentionDays: 20,
      excludedEmailDomains: [],
      excludedPathPrefixes: ['/makers/other'],
    };
    sqlite
      .prepare(`INSERT INTO business_setting_versions(
      id,setting_key,version,value_json,status,revision,change_control,effective_from,
      reason,created_by,created_at,published_by,published_at,last_request_id
    ) VALUES ('shop-policy','first_party_analytics_policy',1,?,'published',1,'simple',1,
      'Fictional shop activity test','reviewer',1,'reviewer',1,'shop-policy')`)
      .run(JSON.stringify(policy));
    for (let index = 0; index < 5; index++) {
      const session = {
        tokenHash: String(index).padStart(64, '0'),
        now,
        policy,
      };
      await recordTrafficEvent(db, {
        ...session,
        eventType: 'page_view',
        path: '/makers/registered',
      });
      await recordTrafficEvent(db, {
        ...session,
        eventType: 'page_view',
        path: '/makers/unrelated',
      });
      await recordTrafficEvent(db, {
        ...session,
        now: index === 4 ? now + 1000 : now,
        eventType: 'product_view',
        entityKey: f.slug,
        path: '/products/' + f.slug,
      });
    }
  }
  return { ...f, set, heart, wishlist, activity };
}
