import test from 'node:test';
import { storefrontPhoto } from '../components/catalog/storefront-image';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { initialRule, parseRule } from '../lib/control-centre/features';
import {
  artworkHeaders,
  isSiteArtwork,
  siteArtwork,
} from '../lib/performance/artwork';
import artwork from '../lib/performance/artwork.json';
import { quietHour } from '../lib/performance/background';
import {
  requestedWidth,
  displaySources,
  validSize,
} from '../lib/performance/images';
import { measure, metrics, speedReport } from '../lib/performance/metrics';
import {
  disabledSpeed,
  speedDefaults,
  parseSpeed,
} from '../lib/performance/options';
import {
  publicList,
  storefrontPage,
  speedOptions,
} from '../lib/performance/runtime';

function fixture() {
  const stored = { value: null as string | null };
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => (stored.value === null ? null : stored),
      }),
    }),
  } as unknown as D1Database;
  return {
    db,
    save: (speed = speedDefaults, mode = 'on') => {
      stored.value = JSON.stringify({
        revision: 'new',
        planned: null,
        rule: { ...initialRule('websitePerformance'), speed, mode },
      });
    },
  };
}

void test('only supported responsive sizes and public paths get additional sources', () => {
  for (const purpose of ['card', 'gallery', 'thumbnail', 'banner'] as const) {
    const path = '/api/product-media/m';
    const img = storefrontPhoto(path, purpose);
    assert.equal(img.src, path);
    assert.equal(img.srcSet, displaySources(path, purpose));
    assert.equal(storefrontPhoto(path + '?zoom=1', purpose).srcSet, undefined);
  }
  const width = (q: string) =>
    requestedWidth(
      new Request('https://test.invalid/api/product-media/m?' + q),
    );
  for (const w of [160, 400, 800, 1200, 1800]) assert.equal(width('w=' + w), w);
  for (const q of [
    'w=400&w=160',
    'w=-10',
    'w=0400',
    'w=2000',
    'w=400&zoom=1',
    'w=1e4',
    '',
  ])
    assert.equal(width(q), undefined);
  for (const src of [
    '/api/seller/documents/1',
    'https://example.test/a',
    '/api/product-media/m?zoom=1',
    '/api/product-media/m/foo',
  ])
    assert.equal(displaySources(src, 'card'), undefined);
  assert.equal(
    displaySources('/api/product-media/m', 'card'),
    '/api/product-media/m?w=400 400w, /api/product-media/m?w=800 800w',
  );
  assert.equal(validSize({ width: 400, quality: 99, refresh: 0 }), false);
  assert.equal(validSize({ width: 400, quality: 80, refresh: -1 }), false);
});

void test('only the named, versioned site artwork can be shared and every copy is smaller than its source', () => {
  for (const [source, variants] of Object.entries(artwork))
    for (const [width, path] of Object.entries(variants)) {
      assert.equal(siteArtwork(source, Number(width)), path);
      const bytes = readFileSync('public' + path);
      assert.ok(bytes.length < readFileSync('public' + source).length);
      assert.equal(
        path,
        '/homepage/fast/' +
          createHash('sha256').update(bytes).digest('hex').slice(0, 24) +
          '.webp',
      );
      assert.equal(
        isSiteArtwork(new Request('https://test.invalid' + path)),
        true,
      );
    }
  assert.equal(
    siteArtwork('/homepage/nepal-craft-hero.webp', 1800),
    '/homepage/nepal-craft-hero.webp',
  );
  for (const path of [
    '/api/product-media/m?w=400',
    '/homepage/fast/unknown.webp',
    '/admin',
    '/account',
    '/checkout',
    '/api/seller/document/1',
  ])
    assert.equal(
      isSiteArtwork(new Request('https://test.invalid' + path)),
      false,
    );
  assert.match(artworkHeaders(false)['Cache-Control'], /^private/);
  assert.equal(artworkHeaders(false)['CDN-Cache-Control'], 'no-store');
  assert.match(artworkHeaders(true)['CDN-Cache-Control'], /s-maxage/);
});

void test('website settings are global, validate before save, and idle work follows Nepal time', async () => {
  const { db, save } = fixture();
  assert.deepEqual(await speedOptions(db), speedDefaults);
  for (const bad of [
    { slots: 5 },
    { batch: 0 },
    { quality: 89.1 },
    { hour: 24 },
    { memoryMb: 0 },
    { cdnUrl: 'not allowed' },
    { edge: 1 },
    { refresh: -1 },
  ]) {
    assert.throws(() => parseSpeed({ ...speedDefaults, ...bad }));
  }
  assert.throws(() =>
    parseRule('websitePerformance', {
      ...initialRule('websitePerformance'),
      mode: 'selected',
      shops: ['s'],
    }),
  );
  const config = { ...speedDefaults, background: true };
  assert.equal(quietHour(config, Date.UTC(2026, 0, 1, 20, 14)), false);
  assert.equal(quietHour(config, Date.UTC(2026, 0, 1, 20, 15)), true);
  assert.equal(quietHour(config, Date.UTC(2026, 0, 1, 21, 15)), false);
  assert.equal(quietHour(speedDefaults, Date.UTC(2026, 0, 1, 20, 15)), false);
  save(config, 'paused');
  assert.equal(await speedOptions(db), disabledSpeed);
});

void test('1, 5, 10, 20 and 40 concurrent fictional visitors keep independent results and share live list reads only', async () => {
  for (const count of [1, 5, 10, 20, 40]) {
    const { db } = fixture();
    let active = 0,
      peak = 0,
      reads = 0;
    const load = async () => {
      reads++;
      await wait(4);
      return [{ name: 'Public' }];
    };
    const group = await Promise.all(
      Array.from({ length: count }, (_, id) =>
        storefrontPage(db, id % 2 ? 'Home' : 'Shop', async (options) => {
          active++;
          peak = Math.max(peak, active);
          const list = await publicList(db, options, 'categories', load);
          list[0].name = String(id);
          active--;
          return list;
        }),
      ),
    );
    assert.equal(peak, Math.min(2, count));
    assert.equal(reads, Math.ceil(count / 2));
    assert.deepEqual(
      group.map((row) => row[0].name),
      Array.from({ length: count }, (_, id) => String(id)),
    );
    assert.equal(metrics(db).busy, 0);
    assert.equal(
      speedReport(db, speedDefaults).sections.reduce(
        (n, row) => n + row.count,
        0,
      ),
      count,
    );
    await publicList(db, speedDefaults, 'categories', load);
    assert.equal(reads, Math.ceil(count / 2) + 1);
  }
});

void test('a queued request sees a pause, failures free their slot, and an edit is visible on the next read', async () => {
  const { db, save } = fixture();
  save({ ...speedDefaults, slots: 1 });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const a = storefrontPage(db, 'Home', async () => {
    await hold;
    throw Error('fixture');
  });
  const b = storefrontPage(db, 'Shop', async (s) => s);
  await wait(3);
  save(speedDefaults, 'paused');
  release();
  await assert.rejects(a, /fixture/);
  assert.equal(await b, disabledSpeed);
  assert.equal(metrics(db).busy, 0);
  await assert.rejects(
    publicList(db, speedDefaults, 'occasions', async () => {
      throw Error('offline');
    }),
  );
  assert.deepEqual(
    await publicList(db, speedDefaults, 'occasions', async () => ['new']),
    ['new'],
  );
  let reads = 0;
  await Promise.all(
    [1, 2].map(() =>
      publicList(db, disabledSpeed, 'categories', async () => ++reads),
    ),
  );
  assert.equal(reads, 2);
});

void test('the speed panel uses the current time limit and only offers to pause enabled photo work', async () => {
  const { db } = fixture();
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SpeedOverview } =
    await import('../components/admin/performance-settings');
  const cached = async () => new Response(null, { status: 304 });
  await measure(db, disabledSpeed, 'Photo', cached);
  await measure(db, speedDefaults, 'Shop', cached);
  assert.equal(metrics(db).browserReuses, 0);
  await measure(db, speedDefaults, 'Categories', cached);
  await measure(db, speedDefaults, 'Banner', cached);
  assert.equal(metrics(db).browserReuses, 2);
  const now = Date.now();
  for (const ms of [20, 30, 800, 801])
    metrics(db).samples.push({
      section: 'Home',
      at: now,
      ms,
      wait: 0,
      failed: false,
    });
  const panel = (options: typeof speedDefaults) =>
    renderToStaticMarkup(
      createElement(SpeedOverview, { report: speedReport(db, options, now) }),
    );
  const normal = panel(speedDefaults);
  assert.match(normal, /2 of 4 took 800 ms or longer/);
  assert.match(normal, /2 browser copies confirmed/);
  assert.doesNotMatch(normal, /pause work on older photos/i);
  assert.match(
    panel({ ...speedDefaults, background: true }),
    /pause work on older photos/i,
  );
  assert.doesNotMatch(
    panel({ ...speedDefaults, photos: false, background: true }),
    /pause work on older photos/i,
  );
  assert.match(
    panel({ ...speedDefaults, slowMs: 801 }),
    /1 of 4 took 801 ms or longer/,
  );
});

void test('only bounded anonymous timing summaries remain and disabled monitoring stores nothing', async () => {
  const { db } = fixture();
  await measure(db, disabledSpeed, 'Shop', async () => 1);
  assert.equal(metrics(db).samples.length, 0);
  for (let i = 0; i < 303; i++)
    await measure(
      db,
      speedDefaults,
      'Shop',
      async () => new Response('PRIVATE', { status: i === 302 ? 503 : 200 }),
      825,
    );
  const report = speedReport(db, speedDefaults);
  assert.equal(report.sections[0].count, 300);
  assert.equal(report.sections[0].errors, 1);
  assert.equal(report.sections[0].slow, true);
  assert.equal(report.history.length, 8);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
  assert.equal(
    speedReport(db, speedDefaults, Date.now() + 3601000).sections.length,
    0,
  );
});

void test('a burst of complex searches cannot fill the settings queue or make Home and Shop wait for the whole burst', async () => {
  const { db, save } = fixture();
  save({ ...speedDefaults, slots: 1 });
  let lookups = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    lookups++;
    return prepare(sql);
  };
  const started: string[] = [];
  const hold = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const first = storefrontPage(
    db,
    'Shop',
    async () => {
      entered.resolve();
      await hold.promise;
    },
    true,
  );
  await entered.promise;
  const before = lookups;
  const searches = Array.from({ length: 40 }, (_, i) =>
    storefrontPage(
      db,
      'Shop',
      async () => {
        started.push('filter-' + i);
        return i;
      },
      true,
    ),
  );
  const home = storefrontPage(db, 'Home', async () => started.push('home'));
  const shop = storefrontPage(db, 'Shop', async () => started.push('shop'));
  await wait(1);
  assert.equal(lookups, before);
  assert.equal(started.length, 0);
  hold.resolve();
  await Promise.all([home, shop, first]);
  assert.deepEqual(
    await Promise.all(searches),
    Array.from({ length: 40 }, (_, i) => i),
  );
  assert.deepEqual(started.slice(0, 3), ['home', 'shop', 'filter-0']);
  assert.deepEqual(
    started.slice(2),
    searches.map((_, i) => 'filter-' + i),
  );
  assert.equal(metrics(db).peak, 1);
  assert.equal(metrics(db).busy, 0);
});

void test('a failed performance settings read cannot open unlimited page loads', async () => {
  const db = {
    prepare: () => {
      throw new Error('busy');
    },
  } as unknown as D1Database;
  let active = 0,
    peak = 0;
  await Promise.all(
    Array.from({ length: 32 }, () =>
      storefrontPage(
        db,
        'Shop',
        async (options) => {
          assert.equal(options, disabledSpeed);
          peak = Math.max(++active, peak);
          await wait(1);
          active--;
        },
        true,
      ),
    ),
  );
  assert.equal(peak, disabledSpeed.slots);
  assert.equal(metrics(db).busy, 0);
});

void test('the live check rejects a fast HTTP 200 error page, a partial page and redirects', async () => {
  const { checkStorefront } =
    await import('../scripts/deployment/check-storefront.mjs');
  const errorPage =
    '<main id="main-content"><div role="alert">Let’s try that again. This page couldn’t load.</div></main>';
  const home =
    '<main id="main-content"><div id="categories"></div><section id="customer-care"></section></main>';
  const shop =
    '<main id="main-content"><form data-form-id="catalog.filters"></form><div aria-label="Quick filters"></div></main>';
  for (const page of ['Home', 'Shop'] as const) {
    const check = (body: string, status = 200) =>
      checkStorefront(page, 3000, async (url, init) => {
        assert.equal(
          url,
          'https://hastabazaar.com' + (page === 'Home' ? '/' : '/shop'),
        );
        assert.equal(init?.redirect, 'error');
        assert.equal(init?.credentials, 'omit');
        return new Response(body, {
          status,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      });
    const content = page === 'Home' ? home : shop;
    assert.equal((await check(errorPage)).passed, false);
    assert.equal(
      (await check('<script>' + content + '</script>' + errorPage)).passed,
      false,
    );
    assert.equal((await check(content.slice(0, -7))).passed, false);
    assert.equal((await check(content, 302)).passed, false);
    assert.equal((await check(content, 503)).passed, false);
    assert.equal((await check(content)).passed, true);
  }
});
