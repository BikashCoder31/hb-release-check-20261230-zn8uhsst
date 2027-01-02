# Super Admin Control Centre

Before a rollout, follow the [release checks](../../README.md#release-checks). Use **Check setup** to see which tools are ready in this environment. Keep paid features off until the records, funds and approvals are in place.

Open **Settings → Control Centre** as a Super Admin. Changes belong to the current environment. History shows the latest 80 feature changes in Nepal time. Favourites stay in the current browser and are separate for each staff member. The list of linked editors covers 17 areas. Follow the link to use the editor that owns an existing policy, its validation and approvals.

Choose **All settings** to find the 62 links to editors, reports and work queues. Pick an update to narrow the list. Try **additional shop** or **delivery fee** to open the delivery price editor. Daily work and reports are listed separately. The selected update stays in place when you switch between **Features** and **All settings**.

For new changes approved by two people, **History** shows who requested and who approved the change, both times in Nepal and both reasons. Search by either name or reason. Older records are unchanged. Use **Open full activity history** for earlier requests and decisions.

## What this local version controls

The 87 controls below have separate settings in each environment. Twenty-one start off. A new shop starts with manual opening. Seller registration is free by default. Staff help with activation is available only after registration opens and the owner invites someone. The practice and real registration settings are separate.

- **[Update 14 · Website performance](http://localhost:3018/admin/control-centre?update=14)** shows recent page times and photo work. Choose **Manage** to adjust photo quality, public page work, quiet hours and warning levels. Older photo preparation and CDN sharing start off. Keep them off until the host is ready. [See timing, recovery and hosting checks](../performance/README.md).

Under **Settings → Control Centre → Update 14 → Customers**, a Super Admin can change **Account dropdown**. It starts on for everyone signed in. Seller links follow shop access. Staff links also need **Staff link in the shop**. Staff without a customer role see a note about using a customer account and can sign out. They do not see shopping shortcuts in the header, phone menu or footer. Staff who also have a customer role keep their shopping shortcuts. Pausing the dropdown opens the dashboard directly for customers and leaves a sign-out button for staff without a customer role. Changes apply when the header next loads, now or after the scheduled time in Nepal. A newer choice replaces an older plan. Check **History** and turn the menu back on to restore it. Orders and sign-ins stay as they are.

In **Settings → Control Centre → Update 14 → Sellers**, a Super Admin can manage **Seller Studio account menu**. It starts on for both types of seller. Choose all shops or selected shops and tick the shortcuts to show. A new applicant without a saved shop uses the all-shops setting. Account security and sign out stay available. The separate daily menu and all existing applications, reviews, permissions, bank checks, orders and payout holds stay in place.

- Choose a shop view, profile or registration, bank details, documents, reminders, help, shopping, products and staff shortcuts. Bank reminders follow the existing start time and bank access rules. Admin links also require current staff access and **Staff link in the shop**. Sellers only see a public link when their shop is public. A private preview stays inside Seller Studio.
- Apply now or schedule changes in Nepal time. Reopen the menu to check the latest choices. Reload Seller Studio after switching between the simple and full menus. A newer decision replaces the earlier plan. Open **History** to check past choices, then save the choices you want again to restore them.

Under **Settings → Control Centre → Update 14 → Sellers**, a Super Admin can change three bank settings. All three start on. Changes apply now or at the scheduled Nepal time. Check **History** for the previous choice, who changed it and why. To go back, save the earlier choice again. A newer decision replaces an older plan.

- **Bank details at registration** applies to all makers selling through Hastabazaar and all registered businesses. The default is **I’ll add them later**. **Add bank details now** opens Earnings after the application is saved. Pausing this choice delays new bank submissions until shop approval. Existing reviews and corrections can continue, including a first account taken back for a new file.
- **Bank reminders** can apply to all shops or selected shops. Start after registration by default, after a first recorded sale or when earnings are ready. Seller Studio shows one reminder while an account is missing and the seller can add it. There is no email job. Turning reminders off leaves the status and any review notes in Earnings.
- **Remove a bank document** applies to all shops or selected shops. The owner can take a first, unverified account out of review. A fresh check at save time protects against old pages. Pausing removal still allows replacement. Earlier files remain in private history. Turning removal back on never restores withdrawn files. The seller can send a new file from Earnings.

Review bank submissions in the existing review queue. No setting releases a payment hold or changes past orders, account approvals or payment records. Payouts still require a verified account and all other checks.

- **Remove submitted registration files** is on for all open applications. A seller can remove a draft upload at any time. After submission, the seller chooses **Remove file**, then submits the updated details. **Undo removal** is available until submission. The file leaves the application and staff review queue. Private review history stays. Verified files, bank records and protected changes stay locked. Required files still need to be supplied before approval.
- Under **Security & privacy**, a Super Admin can pause new removals immediately or schedule the pause in Nepal time. The setting applies again when a seller submits an open form. Turn it back on to allow new removals. Earlier removals stay in effect. Use **History** to check who made a change and why.
- **All updates** lets you choose a topic by name or number. Try [Update 6 · Seller Studio](http://localhost:3018/admin/control-centre?update=6). Open **Manage** to review the impact of a change. Look below the switches for related settings such as the daily AI limit. Select **All updates** to clear the filter.
- **Blocked or needs setup** shows features that are switched on or limited to shops but cannot be used under the current rules. Follow the link to a required setting or open **Check setup**. If a shop is selected, all the settings it needs must allow the same shop. A shared pickup needs two eligible shops with different owners.
- **Check setup** groups 17 controls under seven tasks. Expand a task to see what each switch does, check the tools it needs and open the right page. The status is the saved rule. A practice workspace, missing keys or a missing ledger can still block the action. These limits apply on the server too.

- **Preview** shows a customer, seller, staff or Super Admin view of the feature rules. Pick a shop and a future change time to try a planned rule. This view reads settings only. It never signs you in as another person, places an order or books a pickup. Use the Super Admin view to check private document upload status and recent staff access counts. For **Book several pickups**, compare **Staff** and **Super Admin**. If only Super Admin can book a group, staff can still book one parcel at a time.
- **Scheduled** shows saved changes by Nepal date. **Approvals** shows requests waiting for a decision.
- **Recent** shows the eight most recently changed features. **History** shows the reason, time and person for each change. Compare the earlier and later choices to see what changed, even if the feature stayed on.
- **Check a shop** shows which shop-specific rules apply. It does not sign you in as the seller. Approvals, account permissions, holidays and stock still apply.
- **Emergency** lets you review an immediate pause before saving. Check the scheduled change you will replace. Use History to review an earlier rule when the problem is fixed.
- Search by name or topic. Open **Manage → See an example** to see how a setting affects people. All dates for scheduled changes use Nepal time.

| Update | Feature | Starts | What happens when off |
| --- | --- | --- | --- |
| 1 | Automatic shop opening | On | New approvals and first publications use manual opening. Open shops stay open. |
| 2 | Price-only requests | On | Stop new price-only requests. Keep current offers, savings, drafts and submitted reviews. |
| 3 | Registered seller requests · practice only | On | Pause new practice requests. Allow corrections, earlier receipts and scheduled reviews to continue. |
| 3 | Staff help with practice upgrades | On | Stop new permissions and staff edits. Makers can still remove access or finish on their own. |
| 3 | Registered seller readiness review | **Off** | Stop new requests. Staff and makers can still finish existing reviews and read earlier decisions. |
| 3 | Registered shop activation | **Off** | Stop new requests and activation. Keep corrections, cancellation, quotes and history. |
| 3 | Staff help with registered shop activation | On | Stop new invites and staff notes. Keep earlier notes. Owners can remove access and continue on their own. |
| 3 | Registered seller fee payments | **Off** | Pause new fee instructions and matching. Keep previous quotes, credits and open finance work. |
| 4 | Find a gift | On | Remove the guide. Standard shop filters and shared product searches still work. |
| 4 | Shop by size | On | Hide the size filter and ignore old size links. Buyers can still pick a size on each product. |
| 4 | Gift seasons | On | Show the usual occasions. Keep dates for later use. |
| 4 | Gift discovery reports | On | Hide this report. The site’s data collection rules stay the same. |
| 4 | Shop filters and counts | On | Use the usual names and order. Hide extra counts, origin and materials. Ignore those two choices in old links. |
| 4 | Gift ideas by recipient | On | Skip the recipient question. Other gift choices stay available. |
| 4 | Check product facts | On | Stop new checks. Keep approved facts until they are replaced. |
| 5 | Staff link in the shop | On | Hide the shop shortcut. Staff can still open Admin directly. Staff with customer access can also use My account. |
| 5 | Approval Centre on Today | On | Hide the summary on Today. Keep the review queues and all required checks. |
| 5 | Hand work to a teammate | On | Stop new handovers. Keep the task, current access and history. |
| 6 | Remove private drafts | On | Keep editing and restoring available. No new drafts can be moved to Older drafts. |
| 6 | Shop holiday mode | On | Stop new breaks. Shops already on a break stay closed until the seller reopens them. |
| 6 | Ask staff for listing help | On | Pause new requests. Keep saved drafts, earlier requests and staff replies. |
| 6 | Start with an existing listing | On | Stop new copies. Sellers can keep editing their drafts and published items. |
| 7 | Brand choices and size examples | On | Keep brand and size fields and saved answers. Hide the shortcuts and examples. |
| 7 | Size chart photos | On | Hide chart photos and stop new ones. Keep saved photos and written sizes. |
| 7 | Reuse size guides | On | Stop making copies. Guides already saved stay on the product. |
| 7 | Manage brand names | On | Stop changes. Keep earlier decisions and the names shoppers already see. |
| 7 | Filter by brand | On | Hide the filter and ignore brand choices in old links. Keep saved brands. |
| 8 | Set up two-step sign-in | On | Pause new optional setups. Keep current checks, required steps and account recovery. |
| 8 | Remove submitted registration files | On | Pause new removals. Sellers can still clear drafts and replace files. Earlier removals stay in effect. |
| 8 | Account safety shortcuts | On | Remove the extra links. Security and privacy tools stay available in account settings. |
| 8 | Protect older documents | **Off** | Pause new checks and copies. Keep access checks, saved copies and history. |
| 9 | Payment and parcel filters | On | Use the standard order filters. Payment tasks, tracking, returns and refunds stay available. |
| 9 | Extra time for returns | **Off** | Use 7 days for eligible returns, 15 days for sealed items and 48 hours for damage reports on new orders. Keep earlier promises. |
| 9 | Packing change requests | On | Stop new requests. Buyers, sellers and staff can still finish an open request. |
| 9 | Correct delivery details | On | Stop new corrections. Keep saved addresses, past changes and tracking. |
| 9 | Change quantity or payment before packing | **Off** | Block new changes. Existing orders and their receipts stay available. |
| 10 | Quick review tags | On | Stop adding new tags. Keep past reviews and approved tags. |
| 10 | New product reviews | On | Stop new ratings, comments and photos. Keep existing reviews, replies and support open. |
| 10 | Customer photo gallery | On | Hide the gallery. Each approved photo stays with its review. |
| 10 | Helpful reviews | On | Stop new votes. Keep earlier counts and let people undo their vote. |
| 10 | Correct published reviews | On | Stop new corrections. Staff can finish checking earlier requests. |
| 10 | Service and delivery ratings | On | Stop new scores. Keep earlier scores in staff reports. |
| 10 | Review reminders | On | Hide reminders. Customers can still open an eligible review themselves. |
| 10 | Points for verified reviews | **Off** | Stop new offers. Keep previous awards and their records. |
| 11 | Choose items in the cart | On | Use the full cart for new checkouts. Keep saved items and past orders. |
| 11 | New orders | On | Stop new orders across all shops. Keep carts, receipts, existing payments, deliveries, returns and refunds. |
| 11 | Send to different addresses | On | Stop new guided orders. Keep confirmed orders and leave the other items in the cart. |
| 11 | Send parcels together | **Off** | Stop new groups. Keep tracking and existing handovers. |
| 11 | Cart limits | On | Use the standard limits of 20 lines and 10 pieces per line. Keep saved carts. |
| 11 | NCM weight charges | **Off** | Off uses the existing delivery rates. Pause stops new NCM quotes. Keep earlier orders unchanged. |
| 11 | Delivery discounts | **Off** | Stop new discounts. Keep delivery charges and discounts already agreed. |
| 12 | Compare products | On | Hide the comparison tools and close comparison links. Product pages stay open. |
| 12 | More from this shop | On | Hide these suggestions. People can still visit the shop. Orders and saved items stay the same. |
| 12 | Search within a shop | On | Show all public items from the maker. Old search links open the full collection. |
| 12 | Ask about a product | On | Stop new questions and hide public answers. Keep previous private messages. |
| 12 | Show approved answers | On | Hide public answers and pause publishing. Keep private conversations. |
| 12 | Ask for a quote | On | Stop new quote requests. Buyers and sellers can still read past replies. |
| 12 | Follow a shop | On | Stop new follows. Customers can see their saved shops and unfollow them. |
| 12 | New items from followed shops | On | Hide new items in this feed. Saved shops stay on the list. |
| 12 | Share a shop | On | Hide sharing tools. Public shop links still work. |
| 12 | Help me choose | On | Hide suggestions. The comparison table still works. |
| 12 | Custom work for an order | **Off** | Pause new designs, order links and starts. The shop can finish work it already started. Buyers can still withdraw unanswered requests. |
| 12 | Meet the maker | On | Hide this extra section. Keep the shop name and products. |
| 12 | Zoom in on photos | On | Keep the usual photos without the zoom tool. |
| 12 | Organise saved items | On | Stop new lists and additions. Keep earlier lists and allow removal. |
| 12 | Report a shop | On | Stop new reports. Keep previous reports and regular support available. |
| 12 | Shop activity | On | Hide the summary. Keep saved records and the current data collection rules. |
| 13 | Shop invoice printing | **Off** | Print one A4 copy. Keep the original invoice and all its details. |
| 13 | Print packing slips | On | Hide the print option. Sellers can still prepare orders on screen. |
| 13 | Parcel labels and scanning | On | Stop printing and checking codes. Keep packing slips and past checks. |
| 13 | Print several parcels | On | Keep single printing available when the shop can print packing slips. |
| 13 | Record a pickup receipt | **Off** | Stop new receipts. Keep earlier records and courier tracking. |
| 13 | Parcel storage | **Off** | Stop new storage and moves. Keep the history and let Super Admin release stored parcels. |
| 13 | Warehouse stock | **Off** | Stop new intake. Keep stock history and allow safe returns and releases. |
| 13 | Seller packing checklist | **Off** | Remove the extra checklist. Weight, payment and pickup checks still apply. |
| 13 | Packing reminders | **Off** | Stop extra reminders. Keep order deadlines and open work. |
| 13 | Private packing photos | **Off** | Stop new photo requirements. Keep earlier evidence private. |
| 13 | Staff help with packing | **Off** | Stop new invitations and staff starts. Keep history and let the seller remove access. |
| 13 | Start several orders | **Off** | Start orders one at a time. Keep work already started. |
| 13 | Warehouse bills | **Off** | Stop new bills. Keep existing bills, credits and reports. |
| 13 | Book several pickups | On | Book one pickup at a time. Keep earlier bookings. |
| 14 | Website performance | On | Use standard photos and separate page reads. Pause new photo jobs and measurements. Keep originals and completed orders. |
| 14 | Account dropdown | On | Customers go straight to their dashboard. Staff without a customer role can sign out in the header. |
| 14 | Seller Studio account menu | On | Use the simple account menu. Keep seller pages, account security and sign out available. |
| 14 | Bank details at registration | On | Wait until shop approval for new bank accounts. Keep reviews, corrections and payouts open. |
| 14 | Bank reminders | On | Hide reminders. Earnings still shows payment checks and any fixes needed. |
| 14 | Remove a bank document | On | Pause new removals. Sellers can still replace a wrong file. Verified accounts stay protected. |

## Changing a feature

1. Search for a feature or choose **All settings** to browse by area.
2. Choose **Manage**. Set availability and, where supported, select shops. Each feature can have one upcoming change. Replacing it removes the previous schedule.
3. For the packing checklist, write one check per line. For example, “Match the colour to the order.” Choose an optional drawing for a step to show the seller what you mean. If you edit that step, check the drawing again.
4. Leave the time blank for an immediate change. Otherwise choose a future Nepal time within one year. Add a reason and choose **Preview change**.
5. Check who can use the feature and what will change. **Shop settings affected** counts shops where access or an available setting will change at the chosen time. A shop can stay blocked by another setting or missing setup. Choose **Confirm change** or **Send for approval**. If you lose the confirmation, refresh and check **Approvals** and **History** before trying again.
6. To reverse a rule, choose **Review previous settings** in History. A change that cancelled or replaced a schedule also shows the cancelled choice and its Nepal time. Choose **Review cancelled choice** to use those settings again. Enter a new time to schedule them. Review and confirm as a new change. This preserves previous actions and receipts.

## Usage and saved choices

[Usage and costs](http://localhost:3018/admin/control-centre?view=usage) lists open orders, shops packing orders, reviews, active staff, recent document views and decisions waiting for review. Check the delivery budget before raising a discount. Earlier discounts still count after a pause. Use the links to see the points programme, shop reports or storage fees and credits. Reload after other people make changes.

Choose **Manage → Reuse a saved choice** to start from one of the last five different choices for a feature in recent history. Check the shops, dates and amount. Enter the reason and review your change. You can cancel before saving. Reusing a choice does not copy an approval.

## Sensitive changes

Confirm your password for any change to optional two-step setup. You also need it to enable or schedule new orders, automatic shop opening, seller readiness reviews and the controls shown in **Check setup**. Your own sign-in checks still apply. Staff cannot remove another person's sign-in protection here. A pause affects optional setup. Super Admins who must set up two-step sign-in still need to confirm their app and save their recovery codes.

One eligible Super Admin can prepare and approve the same change. You can do this even when other Super Admins are available. History records each step. A second reviewer can help if you choose. The same rule applies to pending promotions, staff permissions, payouts and high-value refunds. Staff still need the right access and evidence.

When a change goes to **Approvals**, open it, check the details, enter a reason and confirm the decision. You can approve your own request or withdraw it. Review any new storage charge, funded delivery offer, NCM weight rate, private packing photo rule, longer return window or permission for staff to pack. Switching back to standard NCM rates also needs review. Use **Pause** to stop new bookings right away.

A request expires after one day, when the current or proposed schedule takes effect, or when the setting changes, whichever happens first. An immediate stop on new orders can still be made without waiting.

## Service checks

Open **Settings → Control Centre → Check setup → Open service checks**. Only Super Admin can open this page. The time beside the heading is the time the page read the records. Reopen the page after making a change. A practice result belongs to this page visit. It cannot turn a feature on, record a payment or approve work.

| Where to start | What to do | What to check before use |
| --- | --- | --- |
| Seller documents | Choose **Check documents**. In the checked local preview, choose **Practice recovery**. The sample uses temporary keys and a made-up file. | Check the separate count of originals kept without encryption. On a configured site, use **Test recovery** with the restored keys. You can request and approve each copy yourself in two steps. See [document recovery](../sellers/proof-storage.md). |
| Seller fees and review points | **Fee settings** and **Points settings** return to the matching rule. Use **Fees and waivers**, **Bank accounts** or **Loyalty programme** to change the underlying details. | Both records have separate checks. If either update is missing, incomplete or different, leave that feature off and ask the service owner to check it. A working record alone does not authorize a fee or an award. |
| Printer, scanner and courier | **Open equipment check**. Scan the printed sample, record the courier handover, check tracking and confirm return. Each step is saved. | A previous valid check keeps its end date during renewal. A reported problem stops new intake. Follow the [equipment guide](../orders/warehouse-checks.md) with a physical parcel. |
| Payment and email | Choose **Test payment** or **Test email**. Read the result and repeat if needed. Only the checked local preview offers these buttons. | A sample checks the payment rules or a private test inbox. For actual outcomes, use **Open payments** and **Email delivery**. See [payment checks](../payments/local-check.md) and [email checks](../email/local-mail-check.md). |

**Records checked** means the required database definitions matched a reviewed version. **Check unavailable** means the site could not inspect them. Reload once, then ask the service owner for help. Key storage, database installation and provider credentials remain outside the dashboard. Never paste a private key, password or customer details into a test.

## Seven groups in Check setup

1. **Register a seller.** Check the business, owner and receiving account. The owner can invite staff to leave a private note and can remove that access. Only the owner can accept the terms. Use **Review seller requests** to find the cases you can help with. Super Admin checks each listing and the fee before activation. Changes keep the same shop, account, products and history. A change of owner, payee or business needs separate review. Review up to 200 approved or published listings, ten at a time. A larger shop needs separate help. The local preview runs practice requests only.
2. **Protect older documents.** Under **Check documents**, test recovery first. Review and approve your request within 30 minutes. The tool verifies the new copy before using it. The retained original keeps its old format. Protect access to it and keep both key sets and the file history available. See [document recovery](../sellers/proof-storage.md).
3. **Change a quantity or payment method.** A buyer with one eligible cash item can request a new quantity or choose an approved manual bank transfer before packing. The shop agrees and the buyer confirms the full new price. The old order closes only when the new one succeeds. Set a reply time of 1–24 hours. The default is 24. Existing requests keep their deadline. Staff can see the history. The extra choice **Include cash orders from several shops** starts off. It allows one eligible parcel in a mixed cash order to change. Check both totals. Ask support about earlier payments, discounts or other changes. See [customer settings](../reviews/customer-settings.md).
4. **Points, custom work and shared deliveries.** Under **Points for verified reviews**, choose the dates, equal points per review, daily cap and total cap. The loyalty programme must cover the cost. For **Custom work for an order**, agree on the design in Product questions. Match the exact made-to-order item, quantity and price on a released bank-paid order. Set a separate time of 1–24 hours for the shop to start. The default is 24. Each offered design keeps the time shown. Changes need the other person's agreement. The person who suggests a change can withdraw it. Super Admin can see the reply deadline and work in progress on the order without seeing private designs. The shop checks the result before packing. To **Send parcels together**, use one paid order with two sealed shop parcels in storage at the same site. You can check and approve the quote and pickup yourself. Customers see a shared tracking number and keep their original charges.
5. **Warehouse, printer and courier.** Add an open bin under **Parcel storage** before enabling new storage. You can still manage bins and release parcels when storage is off. **Record a pickup receipt** needs parcel weight records. The seller also needs packing slips, parcel codes, a weighed parcel and a booked pickup. For warehouse stock, print a sample and scan the code. Record handover, tracking and return. Staff repeat these checks within 30 days of scanning the sample. A future start needs a check that will still be valid then. Picking and release also need saved parcel weights. Receive and inspect seller stock, then pick an exact lot for a reserved order. Record loss, return or release and ask the seller to recount when needed. Stock stays with the shop. Fee notes do not issue a bill. To charge a new storage fee, choose **Warehouse bills**. Check the shop owner’s decision in **Stock and fees by shop**. See [warehouse checks](../orders/warehouse-checks.md) and [seller packing](packing-guide.md).
6. **Delivery charges.** Check parcel weights and the courier agreement. Start without a delivery discount. If you offer one, review the budget and per-order limit before approval. See [cart and delivery](../checkout/cart-delivery-controls.md).
7. **Gift seasons and reports.** Open **Edit gift seasons** and select an occasion. Set its group and dates in Nepal time. If the site cannot save season dates, you can still edit occasions. Visit reports depend on **Analytics and retention** and can be paused separately.

## Print a shop invoice

Under **Shop invoice printing**, choose A4, A5 or a 100 × 150 mm thermal sheet and one to three copies. This applies to **Print or save as PDF** for an eligible shop invoice. The default is one A4 copy. The standard browser print shortcut uses the original layout. The issued number, names, language and amounts stay as they were. Check one sample on your printer before changing a whole shop.

## Everyday examples

- **Review points** use two budgets. Check the loyalty programme and the limits for reviews. If the daily review limit is 50 points and one customer already received all 50, no more review points are available that day unless the limit changes. The daily limit resets at midnight in Nepal. The total limit and offer dates still apply.
- **Category names** can be edited in **All settings → Products & catalogue → Categories and gift occasions**. Edit the name and choose **Save entry**. Check the name in **Seller form** and **Search filters**. The site uses English labels, including gift occasions in a seller’s product preview. Existing translations stay saved for matching searches. Editing an English label keeps the previous translation.

- **Cart limits** also apply when a buyer asks to change the quantity before packing. A lower limit does not reduce an existing order. Check the new quantity before confirming a replacement.
- Turn off **Size chart photos** to hide the photo in the shop and in the customer preview used by sellers and reviewers. The saved photo and written sizes stay in place.

- **Find a gift** lets you name the guide, show up to five budget buttons and choose when to suggest ready items. Type 0 days to stop automatic suggestions. Buyers can always set their own budget.
- **Remove private drafts** starts with 30 days under Recently removed. Choose 1–365 days for future removals. Previously removed drafts keep their own period. After that, sellers can still restore the draft from Older drafts. Nothing is erased.
- **Registered shop activation** includes [private business documents and the owner’s agreement](../managed-commerce/conversion.md). Check private storage before enabling this for a shop. A helper can give advice. Only the owner sends the papers and signs. A separate Super Admin checks every file in **Sellers → Registered shop requests**. Use **Registered seller requests · practice only** in a test workspace with sample details.
- **All settings → Marketplace → Registered seller fees and waivers** starts free for both paths. You can set different amounts, waive the fee for selected shops and schedule a change. An application keeps its original quote. Practice fees are separate. Once Finance verifies a full credit, the approving Super Admin can activate now or schedule a start. The fee switch, approved account, independent check and original receipt must still match at that time. See [seller registration](../managed-commerce/conversion.md).
- **Extra time for returns** starts off. Super Admin can set 7–90 Nepal calendar days after delivery for eligible items and exchanges, 15–90 days for intact seals and 48–720 hours for visible damage. Sealed goods always get at least the ordinary time. Later damage reports still get reviewed. Allow enough time for review points to be claimed and check payout holds before extending returns. A payout can happen before a return. The change does not add any seller deduction, delay a payout or move a refund deadline.
- The approved change applies to new orders in all shops at the chosen Nepal time. Check product pages, previews, the cart, Help and checkout. A stale checkout needs another review. Each receipt and replacement keeps the original times. Use **Pause now** to go back to the standard times for future orders. Check **History** for the old and new times, the person and their reason.
- **Packing change requests** cover plain wrapping, separate wrapping or paper where safe. Choose **Hours to reply** from 1 to 24 hours. The default is 24. The seller must agree and the buyer must confirm within that time before pickup. A new limit or pause keeps the deadline on each open request. If time runs out the original packing stays. Only eligible seller-prepared cash or released, paid bank orders qualify. No price, item, address or stock adjustment occurs.
- **Print packing slips** offers A4 and A5 for seller preparation. Each shop gets its own items, saved choices, quantities and confirmed instructions. This is an internal list. Issue invoices and courier labels separately.

- **Registered seller readiness review** lets the maker request a report on existing documents, selling rights, the receiving account and open commitments. It leaves the shop, listings and money unchanged. A report does not replace a live agreement.
- **Gift seasons** uses the catalogue's own occasion names, dates and order. Open **All settings → Products & catalogue → Gift seasons and reports**. The report counts visits to pages. It hides groups of fewer than five sessions and never asks for gift answers.
- **Start with an existing listing** creates a private draft. Verify the product facts and add new photos, codes and stock. Earlier reviews and approvals stay with the original. If stock changes before a quick edit, check the new count first.
- **Correct delivery details** is limited to one eligible cash parcel before packing or booking, with the same municipality and price. Use a verified phone. A saved address and issued receipt stay as they were. A packing request needs an answer within 24 hours.
- **Send to different addresses** creates one order per destination. Each gets its own quote, confirmation and receipt. Continue in the same tab. Unfinished items stay in the cart. This does not combine shipments.
- **Review reminders** can be hidden for 1 to 90 days or dismissed. The default is seven days. Earlier reminders keep their date. Edit the three pairs of tags and eight prompts. A change to stars or words goes back for review. Points start off. When available, the buyer must opt in. One and five stars earn the same amount after approval and the return window. See [review rewards](../incentives/review-rewards.md).
- **Show approved answers** needs buyer consent for the exact public answer and a separate staff check. Conversations and custom or bulk estimates stay private. A quote never takes a payment.
- **Help me choose** compares available options by price or preparation time. Delivery and fees are checked separately. The budget stays on the comparison page.
- **Seller packing checklist** supports up to 12 common checks and eight additional checks. Choose a category or all items. Mark a check optional if sellers can skip it. Only the steps for the selected items appear. Confirmed customer instructions remain required.
- **Print several parcels** allows 2–20 parcels at once and starts at 10. Keep packing slips on. Enable parcel codes for labels and scanning. A seller can enter a code by hand. The seller's pickup receipt stays separate from courier tracking.
- **Parcel storage** is for sealed, released seller parcels before booking. Set up sites and bins under **Orders → Parcel storage**. A stored parcel cannot be picked up. Super Admin can release it even if storage is paused. This preserves other holds and never changes ownership, stock, fees or courier status.

## Adding the next update

- Register each working feature in features.ts, its update name and area in directory.ts and an English and Nepali example in examples.ts. Add the role or roles to control-preview.tsx. Use requires for a dependency on another control. Every prerequisite is checked when reading, previewing and committing a change. Add a direct link when an authoritative editor already exists. The tests check newly declared business settings for a destination or an explicit availability decision.
- Update the table in this guide. Define its default, scope, prerequisites, example, timing, impact on open work, safe recovery and required approvals. Keep essential protections independent of optional controls.
- Use showControl for optional presentation. Use readControl for writes and include the returned guards in the transaction. Check current authority and exact successful retries before blocking new work. Cover all callers, including background work.
- Prove the Super Admin change through the real readers and writers on isolated fixtures. Check disabled, selected-shop, schedule, stale-screen, rollback and retry paths. Verify small and large layouts. Record remaining work before release.

A new feature still needs an implementation. This requirement applies to future changes even when the feature starts disabled.
