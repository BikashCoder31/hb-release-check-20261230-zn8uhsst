import { pathToFileURL } from 'node:url';

type Page = 'Home' | 'Shop';

// The shared layout, title and links are also present on an error response.
// Look for the two sections actually rendered for this page. Ignore scripts
// and comments, which may contain a serialized copy of an earlier render.
export function hasStorefrontContent(page: Page, html: string) {
  const visible = html.replace(
    /<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi,
    '',
  );
  const main = visible.match(
    /<main\b[^>]*\bid="main-content"[^>]*>([\s\S]*?)<\/main>/i,
  )?.[1];
  if (
    !main ||
    /This page couldn[’']t load|Let[’']s try that again\./i.test(main)
  )
    return false;
  return page === 'Home'
    ? /<div\b[^>]*\bid="categories"/i.test(main) &&
        /<section\b[^>]*\bid="customer-care"/i.test(main)
    : /<form\b[^>]*\bdata-form-id="catalog\.filters"/i.test(main) &&
        /<div\b[^>]*\baria-label="Quick filters"/i.test(main);
}

// Manual, anonymous checks only. Do not follow a redirect, send credentials,
// save the response body or include any page text in a deployment log.
export async function checkStorefront(
  page: Page,
  budgetMs: number,
  get: typeof fetch = fetch,
) {
  const start = performance.now();
  const response = await get(
    'https://hastabazaar.com' + (page === 'Home' ? '/' : '/shop'),
    {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(budgetMs),
    },
  );
  const headersMs = Math.round(performance.now() - start);
  const html = await response.text();
  const elapsedMs = Math.ceil(performance.now() - start);
  const content =
    response.status === 200 &&
    /^text\/html\b/i.test(response.headers.get('content-type') ?? '') &&
    hasStorefrontContent(page, html);
  return {
    page,
    status: response.status,
    headersMs,
    elapsedMs,
    content,
    passed: content && elapsedMs <= budgetMs,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const budgetMs = Number(process.argv[3]);
  if (
    process.argv.length !== 4 ||
    process.argv[2] !== '--production' ||
    !Number.isSafeInteger(budgetMs) ||
    budgetMs < 1 ||
    budgetMs > 60000
  ) {
    throw new Error(
      'Specify --production and a time budget in milliseconds, up to 60000.',
    );
  }
  for (const page of ['Home', 'Shop'] as const) {
    try {
      const report = await checkStorefront(page, budgetMs);
      console.log(JSON.stringify(report));
      if (!report.passed) process.exitCode = 1;
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      console.log(JSON.stringify({ page, passed: false, timedOut, budgetMs }));
      process.exitCode = 1;
    }
  }
}
