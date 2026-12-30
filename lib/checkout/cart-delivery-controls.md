# Managing carts and delivery

Open [Settings → Control Centre → Cart and delivery](/admin/control-centre?update=11) as a Super Admin. Choose **Manage**, check the preview and give a reason. Use the Nepal time shown for scheduled changes. A new decision replaces the previous schedule. Check **Approvals** and **History** before retrying. To reverse a choice, review and save the earlier values again.

| Setting | Starting point | What changes |
| --- | --- | --- |
| Cart limits | 20 different items, up to 10 of each | Choose a smaller limit for all shops. Two different sizes count as two choices. Off or paused uses 20 and 10. Stock can still limit how many buyers order. |
| NCM weight charges | Off, using the original site rate | Set included grams, maximum grams and the percentage of the door delivery price added per extra kg. Check and approve price changes in **Approvals**. Pausing stops new quotes and bookings. |
| Delivery discounts | Off with no money set aside | Set the minimum item total, the most Hastabazaar pays per order and the total money already set aside. Choose all shops or named shops. Check and approve the offer before it starts. |

As Super Admin, you can approve your own request. Open **Approvals**, check the saved details, give a reason and confirm with your password. Another eligible Super Admin can also do this.

## When a limit changes

Saved carts keep their contents. Customers can reduce quantities or choose fewer items if item selection is on. The same limits apply to Buy now, adding items and submitting a new order. A confirmed purchase can still be retrieved after a pause. Staff resolving an existing bank payment use the original recovery checks.

## How much delivery costs

Use [Delivery charges](/admin/delivery-rates) for district and zone prices. The first shop uses the district rate or its zone rate. A Super Admin can set the share of this price added for each extra shop, across all shops. Use a whole number from 0% (no extra charge) to 100% (the full price). The default is 50%. The total rounds once to the nearest paisa, with half a paisa rounded up.

Review the prices and enter a reason before saving. The new rate starts at once for new manual orders. A buyer with an older quote must review checkout again. Earlier orders, cancellations, returns and invoices keep the agreed rates. Check Rate history in Nepal time and save an earlier value again to undo a change.

The connected Nepal Can Move service uses its own route price for each shop. A missing route or weight check stops checkout with that service. Check [courier settings](/admin/orders/delivery-partners) first. Selecting a weight price does not connect a courier.

For example, a route costs Rs 100 for the first 1,000 grams. The extra price is 40% per kg. A 1,500 gram parcel costs Rs 120. Check the actual courier agreement before approving a change. Staff check the packed weight again before pickup. A new quote never raises the amount on a buyer’s receipt.

## How much Hastabazaar pays

Use only money already set aside for this offer. The setting records an approved spending limit. It does not move money from a bank. The limit includes earlier orders, even after a cancellation, refund, pause or change to the offer. See [Delivery charges](/admin/delivery-rates) for the amount used. Leave room for at least one full discount. If the remaining money cannot cover the full limit per order, new offers stop.

The item total before codes must reach the minimum. All shops in that order must qualify. For each eligible order, Hastabazaar pays the lower of the delivery price and the approved amount per order. Orders sent to different addresses are priced separately. Existing payment replacements, order changes, company tests, restricted test payments and demo courier quotes do not receive a new discount.

The checkout preview reserves no money. If prices or funding change, the buyer reviews the total again. The order records each parcel’s share of the discount and keeps the courier’s original price. Cancelling one parcel leaves the others at the agreed prices. A refund cannot return more delivery money than the buyer paid. Shop payouts stay separate.

## Send parcels together

Shared pickup starts off. Turn on **Parcel storage** for both shops and **Send parcels together** in the Control Centre. Use two sealed parcels from different shops for one prepaid order with a confirmed payment, one address and one warehouse. Choose an active courier that takes manual bookings.

In **Orders → Send parcels together**, choose **Save quote**. Check the saved weight, price and seal against the package and the courier’s written quote. Choose **Approve pickup**. You can do both steps yourself as Super Admin. The buyer and shop owners cannot approve their own order. Approval holds both parcels in storage.

Choose **Record pickup** only after the courier takes both parcels. Enter the tracking number from the courier’s receipt. Both parcels keep their own history and share one tracking number. The buyer’s price stays the same. A pause stops new pickups. Staff can still track parcels already sent.

If a save fails, check **Recent receipts** before trying again. Never arrange a second pickup. If the quote or staff access changed before booking, check that the courier has no booking or parcel, cancel the plan and save a fresh quote. Cancelling a plan keeps both parcels in storage.

## Cash on delivery

Check each parcel on its own. A Super Admin can match cash for their own order or shop. Check the company bank credit and any fees before saving. A bank correction still on hold must be resolved first.

For a rider’s earlier cash claim, open the parcel and choose **Review exact remittance in Incoming payments**. Even if you were the rider, you can check your own claim as Super Admin. Match the amount to the verified company cash handover for that rider. If the evidence is wrong, choose **Reject claim** on the parcel and check the reference and amount before confirming. The claim stays in history and the balance still due stays the same.

## Checks before wider use

Check the current courier rates and approved funds with the people responsible for them. The local tests use disposable records, simulated rates and intercepted requests. They do not confirm live courier prices, bank funding, pickup, or the behaviour of a production database under load.
