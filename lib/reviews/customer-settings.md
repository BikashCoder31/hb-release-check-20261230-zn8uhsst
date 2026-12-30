# Orders and ratings

A Super Admin with permission to manage business settings can open **Settings → Control Centre**. Choose **Customer orders** or **Ratings and reviews**, then **Manage**. Check the before and after values, add a reason and confirm. Leave the Nepal start time blank to apply the change now. A newer decision replaces the earlier schedule. Use History to check who made the decision. To go back, preview and save the earlier values as a new decision.

## Customer orders

My orders shows 20 matching orders per page. Search by order number, seller or item. The counts follow the search. Switching tabs keeps the search and starts on page one. The extra filters for payments and multiple shops start on. Pausing those filters leaves regular search, receipts, payments, support and refunds available. Open payment requests and questions about delivery appear above the results. Optional review reminders appear below them.

**Change quantity or payment before packing** starts off. Turning it on requires identity confirmation and follows the approval rules for protected settings. It can apply to all shops or selected shops. New orders must also be on. Choose a reply time of 1 to 24 hours. The shop and buyer share this time from the first request. The default is 24 hours. A change to the reply time affects future requests. The shop can agree or decline. Only the buyer can confirm the new order.

**Include cash orders from several shops** also starts off. Turn it on to let a buyer change the quantity in one eligible parcel of an untouched cash order. Only the chosen shop can agree. The buyer sees the total for both orders and the amount for each. For example, a replacement costing Rs 480 and a remaining balance of Rs 235 mean Rs 715 in total. A separate order can add delivery and service fees. Other items stay on the first order. The original receipt remains available. The shop only sees the proposed change to its own item.

- The parcel must have one standard item. All parcels must still be waiting for work to begin. A mixed order stays cash on delivery. A single shop order may also offer a bank transfer if the receiving account passes the current checks.
- The original stock stays reserved while the shop checks. There must be enough available stock to place the new order. A change to the price, payment, stock, delivery or another parcel can block confirmation. The final cancellation and checkout run together. If either fails, the original order stays in place.
- For paid orders, discounts, wallet credit, shared or subsidized shipping, courier quotes, a prior cancellation, or work already in progress, use **Get help with this order**. Never ask the buyer to pay twice. Street corrections stay within the same municipality under **Correct delivery details**.
- A pause blocks new requests, agreements and confirmations. The buyer can withdraw, the shop or Super Admin can decline, and the normal expiry job releases overdue holds. Existing receipts and approved purchases remain available.

## Ratings and reviews

These choices apply to the whole marketplace. New product reviews, quick tags, reminders and edits start on. Review points start off and require separate funding and ledger checks.

| Setting | What to check |
| --- | --- |
| New product reviews | Edit the English and Nepali heading, rating label, tag prompt, title, comment, hint, photo label and send button. Check the form on the item page and in My orders. Buyers choose their own stars for each delivered item. Words and photos are optional. |
| Quick review tags | Three pairs cover appearance, finish and size. Use short, balanced wording in both languages. Move, show or hide a pair together. Previously submitted reviews keep their original phrases. If a selected phrase changes, refresh the page or clear the tags before sending. |
| Review reminders | Choose 1 to 90 days. The default is 7. A buyer can wait or hide the reminder for that order. Changing the delay leaves earlier promises to wait untouched. No email or text is sent. |
| Correct published reviews | Buyers can propose new stars or words. Staff review the exact changes in Reviews. Earlier stars and words stay public until approval. Approval starts a new helpful count. Existing photos, tags, reward offers and the original receipt remain unchanged. |

Turning off new reviews also stops new tags, reminders and private service scores. Staff can still finish earlier moderation work. A buyer can still seek help with an order. Translations cover the rating form and saved tag labels. Some shared form messages, recovery instructions and other account screens use English.

## Local checks

The focused tests in `tests/customer-settings.test.ts`, `tests/customer-settings-browser.test.ts`, `tests/order-adjustment.test.ts` and `tests/order-adjustment-browser.test.ts` use disposable records. Browser checks use local Chromium with intercepted requests. Real courier, bank, phone, screen reader and production database behaviour still require separate verification.
