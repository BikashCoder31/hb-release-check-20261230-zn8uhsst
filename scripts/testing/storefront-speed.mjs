// Read only the checked local copy. This never targets a hosted URL or changes a setting.
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const site = 'http://localhost:3018';
const registry = JSON.parse(
  await readFile(
    new URL('../../lib/performance/artwork.json', import.meta.url),
    'utf8',
  ),
);
const originals = new Map(
  Object.entries(registry).flatMap(([url, images]) =>
    Object.values(images).map((file) => [file, url]),
  ),
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
try {
  const results = [];
  for (const width of [390, 1366])
    for (const mode of ['standard', 'responsive']) {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        deviceScaleFactor: width === 390 ? 2 : 1,
        isMobile: width === 390,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      await page.addInitScript(() => {
        performance.setResourceTimingBufferSize(5000);
        window.scene = { cls: 0, lcp: null };
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries())
            window.scene.lcp = Math.round(entry.startTime);
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries())
            if (!entry.hadRecentInput) window.scene.cls += entry.value;
        }).observe({ type: 'layout-shift', buffered: true });
      });
      // Compare the same layout with standard media URLs without toggling real control data.
      await page.route('**/*', (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== site || !['GET', 'HEAD'].includes(req.method()))
          return route.abort();
        if (mode === 'standard' && req.resourceType() === 'image') {
          if (originals.has(url.pathname))
            url.pathname = originals.get(url.pathname);
          if (
            /^\/api\/(?:product-media|categories\/image|occasions\/image|homepage\/hero-media)\//.test(
              url.pathname,
            )
          )
            url.searchParams.delete('w');
          return route.continue({ url: url.href });
        }
        return route.continue();
      });
      for (const path of ['/', '/shop']) {
        const failures = [];
        const observe = (response) => {
          if (response.status() >= 400) failures.push(response.status());
        };
        page.on('response', observe);
        const response = await page.goto(site + path, {
          waitUntil: 'load',
          timeout: 45000,
        });
        assert.equal(response.status(), 200);
        await page.waitForTimeout(2600);
        const result = await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0];
          const images = performance
            .getEntriesByType('resource')
            .filter((item) => item.initiatorType === 'img');
          const bytes = (items) =>
            items.reduce((sum, item) => sum + item.encodedBodySize, 0);
          const rendered = Array.from(document.images).filter(
            (img) => img.currentSrc && img.complete && img.naturalWidth > 0,
          );
          return {
            ttfbMs: Math.round(nav.responseStart),
            lcpMs: window.scene.lcp,
            cls: Number(window.scene.cls.toFixed(4)),
            imageCount: images.length,
            imageBytes: bytes(images),
            productBytes: bytes(
              images.filter((item) =>
                item.name.includes('/api/product-media/'),
              ),
            ),
            rendered: rendered.length,
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
          };
        });
        page.off('response', observe);
        assert.deepEqual(failures, []);
        assert.equal(result.overflow, false);
        assert.ok(result.rendered > 0 && result.imageBytes > 0);
        results.push({ width, mode, path, ...result });
      }
      await context.close();
    }
  console.log(
    JSON.stringify(
      {
        environment:
          'Checked local development preview in Chrome, anonymous GETs, no throttling',
        method:
          'One sample per layout and page, 2600 ms after load. Standard mode removes display sizes and uses original site artwork. Image bytes are encoded resources initiated by img. Timings include development builds and are indicative only.',
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
