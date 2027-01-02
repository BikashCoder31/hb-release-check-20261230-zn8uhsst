# Update 14 · Website performance

Open [Settings → Control Centre → Website performance](http://localhost:3018/admin/control-centre?update=14) as Super Admin. The page shows recent timings for the current worker. Choose **Manage**, review the changes, give a reason and confirm. Changes can start now or at a Nepal time you choose. Use **Scheduled** to replace an upcoming change and **History** to review who made it. Settings apply across all shops in the current environment.

## What changes for visitors

- The first visit can prepare a smaller WebP image. Future requests check whether it is still public and reuse a matching copy. Widths are 160, 400, 800, 1200 and 1800 pixels. A smaller upload stays at its original size. Quality starts at 80 for generated images. Built-in artwork uses fixed, prebuilt copies.
- The Shop, homepage, product gallery, search suggestions, comparison and maker pages use the same protected media routes as before. Zoom, private previews, size charts, original files, seller evidence and videos keep their own rules. The browser rechecks public upload permissions before reusing a saved copy. Changing the source, watermark, size, quality or photo version changes the copy used.
- The hosted Node process starts with two public page preparations at once. Home, ordinary Shop visits and searches with four or more category or occasion choices take turns when they are waiting. Each group keeps arrival order. A quiet group leaves all slots available to the others. Only the next request checks the current settings when a slot opens. If a read fails or the feature is paused, the server keeps the default two-slot safety limit with no shared reads or measurement. Simultaneous reads of the same public category or occasion list can share work. Each caller gets its own list. No user, page, price, stock or payment response is shared. The local Worker preview keeps request-bound I/O separate. This is control within one process. It does not distribute visitors between servers.
- Checkout, sign-in and order handlers bypass that queue. They still share database and host capacity. Saving a setting does not change open orders, payments or receipts. The storefront also avoids speculative navigation requests on common links.

## Optional work and recovery

- Older product photos start off. This requires the existing authenticated system health job and working private media storage. When enabled, a healthy check during the chosen hour (02:00–02:59 Nepal time by default) can prepare up to two 400 px copies, one at a time. The job skips busy periods, rechecks eligibility before saving and leaves originals intact. A process restart can restart the scan. A repeated check reuses matching copies. No host schedule is installed by this change.
- CDN sharing starts off. Only the fixed, content-addressed artwork listed in `artwork.json` can receive the optional shared cache header. The CDN needs to respect the origin policy. No CDN account, DNS change or connection is created. Browser caching for these files can last one year. The shared header asks for one day. Existing cached public artwork can last until expiry. Rebuild site artwork with `node scripts/prepare-storefront-images.mjs` after changing a built-in image. Keep older files for earlier releases.
- Monitoring starts on. The dashboard shows the last hour, up to 300 recent server timings, with a warning at 800 ms or 1536 MB. The request counts are for the current worker. Memory may be unavailable. The last eight readings contain only page type, time, duration, waiting time and failure status. No URL, search terms, file names, IP addresses or identities are stored. Reload the page to check again. The readings reset on restart.
- The speed panel shows how many requests met or exceeded your time limit. The warning still uses the 95th percentile. For groups smaller than 20 requests, that is the slowest request. Check the recent times before changing a setting.
- Photo counts cover the time since the server process started. A server copy means the server read an existing display file. A confirmed browser copy means the browser checked a photo and the server replied that it could keep using the copy it had (HTTP 304). These counts can overlap. A photo shown straight from the browser's cache without a request cannot be counted here.
- To stop new work, pause Website performance. Standard photos and ordinary catalogue reads continue. To reverse an individual change, restore the earlier values in Manage. For an incorrect smaller photo, use **Refresh saved copies**. This changes which copies new visits use. Older copies and originals remain in storage. Check free space before refreshing.

## Local verification

[Recorded measurements](../../.ecc/benchmarks/update-14-local.json) come from `node scripts/testing/storefront-speed.mjs` with Chrome and the checked preview already running. The script compares the same page layout with original media URLs and responsive URLs. It allows local GET and HEAD requests only.

| Chrome viewport | Page | Standard image bytes | Responsive image bytes | Reduction |
| --- | --- | ---: | ---: | ---: |
| 390 px, 2× | Home | 489,320 | 171,124 | 65% |
| 390 px, 2× | Shop | 229,138 | 95,208 | 58% |
| 1366 px, 1× | Home | 557,574 | 187,566 | 66% |
| 1366 px, 1× | Shop | 331,174 | 119,400 | 64% |

These are encoded bytes from image-initiated requests in a single local sample per page and mode. They exclude preloads attributed to links, scripts and styles. The number of images rendered matched in each pair. Development build and cache timing vary. The separate Node tests use 1, 5, 10, 20 and 40 simultaneous fictional requests with a controlled list read. Those tests exercise queuing and separation of results. They do not establish hosting capacity.

The separate `isolated Shop bursts` regression in `tests/catalogue-search.test.ts` also renders the Shop page with the in-memory marketplace fixture. It alternates an eligible multi-filter result with an empty search and checks each page independently, including the distinction between search results and suggested products. The local 1, 5, 10, 20 and 40 visitor runs completed with 95th-percentile times of 43, 102, 201, 417 and 768 ms respectively. This includes queuing and server rendering. It excludes network transfer, browser work and the hosted database.

Before enabling optional work on a host, check a signed-out page, a withdrawn product, a watermark change, available storage and the authorized health schedule. Confirm actual cache headers at the hosting boundary for versioned artwork and hashed script and style files. Confirm the host still protects pages with account information. Repeat measurements on the packaged release before drawing conclusions about live speed.

## Before and after a manual production switch

Use the public check only for an approved live review. For example, from the checkout run
`node --import tsx scripts/deployment/check-storefront.mts --production 3000`.
This reads Home and Shop once each without signing in or following redirects. The number is the review budget in milliseconds per HTML response, including connection time. It does not change any setting or trigger a deployment. The Website Speed warning in Control Centre measures server work separately.

Check both page contents and timing. A response with status 200 can still be the shared error page. A timeout, missing page sections or a response over budget makes the command fail. Recheck during normal and busy periods. Complete the phone and desktop checks for photos, navigation, filters and prices before signing off. Use isolated fixtures for bursts, never the live shop.
