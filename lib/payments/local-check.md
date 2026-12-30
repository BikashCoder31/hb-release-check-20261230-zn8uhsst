# Test a payment in the local preview

As a Super Admin with permission to manage business settings, open **Settings → Control Centre → Check setup → Open service checks → Payment and email**. Choose **Test payment**. The [local check](http://localhost:3018/admin/control-centre/service-checks#delivery) is available only in the checked preview with simulated payments and QR records.

The sample QR waits for payment. Two checks then find the same test payment. Checkout accepts the sample proof for NPR 840.25 and blocks proof that is one paisa short. A repeat refund and its confirmation count once. The time shown is Nepal time. You can repeat the test. Leaving the page clears the result.

**No money moves.** The test cannot confirm a bank transfer, a real QR payment or a refund. Check the bank record and receipt before releasing an order. The test never places an order or changes a saved receipt.

- **QR or cash records missing** — Ask the service owner to check the local records. This page cannot install an update.
- **Bank setup needs a check** — A Super Admin can review the selected NPR receiving account in **Business settings → Company bank accounts**.
- **New orders paused** — The sample can still run. Check **New orders** in Control Centre for planned changes and history. Checkout still checks the cart, stock and courier.
