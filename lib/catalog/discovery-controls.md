# Search and gifts

Open **Settings → Control Centre → Search and gifts**. These three changes apply to every shop. They start on. Only a Super Admin with permission to manage business settings can edit them.

| Setting | What shoppers and staff see | When paused |
| --- | --- | --- |
| Shop filters and counts | Set filter names and group order. Counts cover categories, occasions, checked materials, verified origin and ready stock. Search suggestions use the same filters. | The usual names and order return. The extra counts and checks disappear. Old links ignore origin and material choices. Existing size, brand and price settings keep working. |
| Gift ideas by recipient | With **Find a gift** on, visitors can pick a person or group. Edit up to eight names and tips in English and Nepali. Move choices up or down. A suggested search is optional. | The question disappears. The other questions still work. Pausing **Find a gift** hides the entire guide. |
| Check product facts | A Super Admin with product review access can check the proof and approve the listing, including for their own shop. Use **Verify origin and materials** in product review. | Staff cannot add new checks. An exact earlier approval can still be published. Previous checks stay in effect until a new full listing replaces them. |

## Filter names and order

Open **Shop filters and counts**. Choose the words for ready stock, verified origin, checked material, brand, size, price and maximum price. Quick filters use English. **More filters** also shows the Nepali name when you add one. For search, sort, category, occasion and minimum price, a blank English name keeps the words from the shop form. A new heading leaves the saved help, choices and checks in place. The minimum price field only appears if the published form includes it. Change the actual category and occasion choices in **Categories and gift occasions**.

Each list keeps its usual order until you move a group. Moving one sets the order for both lists. Choose **Use the usual order for each list** to undo the move while keeping the words. A new name or position cannot make a hidden group available, change a shared link or verify a seller claim. The product cards still describe the facts that staff checked.

## Other items on a product page

Open **Settings → Control Centre → Products and shops → More from this shop**. Super Admin with business settings access can choose all shops or selected shops. The default is on for all shops, with up to four other products. Choose between one and twelve. Only public items with a photo from that shop qualify. Pausing hides the suggestions and the link to them. People can still visit the shop. These display changes leave saved items, orders and receipts alone.

## How to check a listing

1. Read the submitted details. The seller must supply a country and a proof reference for origin. For materials, ask for a short list separated by commas.
2. Check the evidence for this item. Choose only the facts you checked. For materials, check every item in the list. Enter the private proof reference. A seller declaration alone cannot pass this check.
3. Approve the listing through the usual review. Only the published version appears in the shop. The review history shows who checked the facts and when. The proof stays private.
4. If the facts change, approve a new full listing. Check the proof again if the new listing should carry verified facts. A price-only request keeps the current checks. Earlier orders and receipts stay unchanged.

## What the counts mean

Each count shows how many distinct products match that choice together with the other groups. Choosing two materials shows items with either one. A product with both counts once in results. A collection keeps its own category and product limits. Ready stock must match the selected offer, price and dispatch rules. Shops on a break and paused orders cannot count as ready.

## Timing, privacy and recovery

Preview the change and add a reason. Save now or choose a future Nepal time. A later save replaces an earlier plan. Open **History** to check the change. To restore service, save the earlier values again. Existing pages pick up the settings on their next request. The server checks new product approvals again when saving.

Recipients and dates stay in the browser. Only a chosen search word and regular shop filters go into the search link. The date can suggest ready stock. It cannot guarantee arrival.

## Local checks

The disposable tests in `tests/checked-discovery.test.ts` cover permissions, evidence, retries, schedules, replacement listings, exact price changes, counts, shop limits and current filters. The browser test in `tests/checked-discovery-browser.test.ts` uses the editor, product review, shop, product page and suggestion routes at 360 and 1366 pixels. It substitutes a fixture account and sends settings directly to the normal save service. Native MariaDB, deployed services and real seller evidence remain outside these tests.
