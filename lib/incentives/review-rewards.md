# Optional points for verified reviews

## Local implementation and release status

Review points start off. Super Admin can set the amount, daily and total point limits, and start and end in Nepal time in Settings → Control Centre → Points for verified reviews. The normal financial change confirmation applies. Turning it on requires both the review ledger and a published, unpaused loyalty programme with a funded credit conversion and enough budget for the offer. Both controls and both budgets apply at posting. A missing ledger leaves normal reviews, daily claims and existing redemptions available.

The proposed [SQLite](./review-rewards-sqlite.sql) and [MariaDB](./review-rewards-mariadb.sql) extensions are outside the startup migrations. No installed database has been upgraded. Both proposals have posted and reconciled awards on isolated fixtures. Before any rollout the owner must approve funding, terms and schema changes. A release review should still check the target installation’s schema and trigger permissions, the upgrade and recovery procedure, and competing requests through the deployed connection pool.

## Buyer and reader experience

An eligible buyer can opt in when posting a new verified product review. The box starts empty. One through five stars receive the same offer, with or without a comment, tags or photos. The verified submission stores the offer, dates and opt-in. Public readers see the disclosure on the review and its gallery photos even if the programme later pauses. Older reviews, seller replies, edits, helpful votes and private service scores do not create an offer.

Open Rewards to see pending offers and the deadlines in Nepal time. After independent approval, choose **Check this claim** to return to the order’s rating page. The claim opens after the later of the saved ordinary and sealed-goods Nepal calendar windows and the delivery evidence window. The item must have a verifiable delivery, a positive sale amount and paid status. The owner cannot earn for their own shop. Pending, rejected and hidden reviews do not qualify. An open or completed return for the item or an unrejected refund for the order blocks the claim. Ambiguous delivery times and incomplete policy records block earning.

The server rechecks available loyalty and review points when a setting is saved, a buyer opts in and a claim is posted. A due, approved loyalty schedule can take effect in the same transaction as a claim. Reading an offer leaves the schedule unchanged. The offer reserves no funds. Claim before the earlier of the offered end and current end. Pausing reviews, pausing points or reaching a cap stops new awards. Re-enabling the same award and start date can resume a pending offer within its dates. Changing the award or start date requires the earlier terms to be restored for a pending offer to qualify. A day resets at midnight in Nepal. The total limit counts all review points ever issued, including prior settings. The additional review limits share the platform loyalty budget with daily awards.

## Posting and recovery

One successful claim writes one immutable credit to review_points_awards. The delivered item, review and customer request each have uniqueness protection. The posting trigger updates the normal points account, Nepal day issuance, programme issuance and locked conversion rate. The same transaction records a private in-app confirmation. An exact retry returns the original receipt. A changed or repeated request cannot pay twice.

The account reconciles the original signed points entries plus the new review credits. Gross issuance reconciles daily claims plus review awards. Redemption is unchanged and still requires a native redemption, points debit and matching wallet credit in one transaction. Daily claim history and weekly streak logic only read daily claims. Review awards appear separately in Rewards activity, the loyalty report, accounting source rows and the owner’s data export.

A later return or moderation change never silently debits issued points or the wallet. Refund processing remains independent. To investigate suspected abuse, pause new awards and retain the original receipts. No automatic reversal or manual adjustment command is included. A future clawback policy would need an authorized, separate compensating entry and explicit handling of already redeemed credit. Keep the extension in place after issuance, including when paused, to preserve balances and history.

## Evidence

The isolated tests in tests/review-rewards.test.ts and tests/review-rewards-browser.test.ts exercise prior daily balances, equal awards, conversion, concurrent retries, limits, moderation, opting out, returns, refunds, authorization, stale controls and the Super Admin to buyer workflow. Browser traffic stays intercepted. Account identity, confirmation proof and form configuration use synthetic fixtures.

The [MariaDB check](../../tests/review-rewards-native.test.ts) runs only with HB_REVIEW_MARIA_FIXTURE=1. It used the cached MariaDB 10.11.20 image with networking off, no host mounts or exposed ports, and a disposable data directory in memory. The container loaded the project schema and all 57 additive files from the release manifest before the proposed extension. The test uses the project repositories and SQL translation with a test adapter that sends SQL through the container’s private socket. It does not test the deployed application’s connection pool.

On both engines an existing 10-point daily claim remained intact. One-star and five-star reviews each earned 50 points. A third award exceeded the daily limit. Redeeming 100 points posted 1,000 paisa to the wallet and left 10 points. The MariaDB check also rejected a duplicate source and an attempt to edit an award. A forced error just before commit rolled back the second award, then the same request succeeded once on retry.

Run `node scripts/testing/rehearse-marketplace-ledgers.mjs` for both engines with the [registration fee proposal](../managed-commerce/conversion.md). MariaDB uses an offline source fixture with both historical receipt checks and two Super Admins. The offer must wait for the second person's approval. The rehearsal compares the original rows, keys, checks and trigger definitions after reversing the empty ledgers. It refuses reversal after a posting. The full owner migration chain and deployed connection pool remain outside this check. The company-sale migration requires a pricing trigger absent from this historical fixture.
