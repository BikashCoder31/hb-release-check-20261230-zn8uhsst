import assert from 'node:assert/strict';
import test from 'node:test';
import { format } from 'mysql2';
import { adapter, readSource, withLedgerMaria } from './helpers/ledger-mariadb';
import { ledgerReadiness } from '../lib/operations/ledger-readiness';
import { prepareNativeFee } from './helpers/conversion-mariadb';
import {
  loadNativeBaseline,
  rehearseNativePair,
} from './helpers/paired-ledgers';
import {
  seedIncentiveCustomer,
  seedIncentiveInventory,
} from './helpers/incentive-db';
import { claim } from './helpers/loyalty-fixture';
import { previousDailyClaim } from './helpers/ledger-daily';
import { getRewards, redeemPoints } from '../lib/db/repositories/loyalty';
import {
  createProductReview,
  moderateProductReview,
} from '../lib/db/repositories/customers';
import { reviewRewardsReady } from '../lib/incentives/review-reward-funding';
import {
  claimReviewPoints,
  reviewOffer,
} from '../lib/incentives/review-rewards';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { readControl } from '../lib/control-centre/access';

void test(
  'private MariaDB 10.11 pairs fee and review ledgers, restores the baseline and reconciles posting retries',
  { skip: process.env.HB_REVIEW_MARIA_FIXTURE !== '1', timeout: 600000 },
  async (t) =>
    withLedgerMaria(async (native) => {
      const { db, sql, dataDigest } = native;
      const loaded = await loadNativeBaseline(native);
      t.diagnostic(
        'Loaded the historical source, ' +
          loaded +
          ' additive files and both exact receipt checks in tmpfs.',
      );
      const fee = await prepareNativeFee(native);
      await fee.checkBlocked();
      await seedIncentiveCustomer(db, 'customer');
      await seedIncentiveInventory(db);
      const replay = await previousDailyClaim(db);
      const now = Date.now();
      const rule = {
        mode: 'on',
        shops: [],
        checks: [],
        reviewPoints: 50,
        reviewDailyPoints: 100,
        reviewTotalPoints: 200,
        reviewStartsAt: now - 30000,
        reviewEndsAt: now + 60 * 86400000,
      };
      assert.equal(await reviewRewardsReady(db, rule, now), false);
      const reverse = await rehearseNativePair(native);
      // The historical client stripped the comment. The cumulative schema
      // restores it. Both exact definitions must support the same postings.
      const loyalty = await readSource('deployment/babal/mariadb-loyalty-points.sql');
      const start = loyalty.indexOf('CREATE TRIGGER loyalty_redemption_guard ');
      const end = loyalty.indexOf('$$', start);
      assert.ok(start >= 0 && end > start);
      const guard = loyalty.slice(start, end).replace('CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER');
      const install = (body: string) => sql('DELIMITER $$\n' + body + '$$\nDELIMITER ;', false, true);
      install(guard.replace('Division bounds', 'Unexpected change to'));
      assert.equal(await ledgerReadiness(db, 'reviews'), 'changed');
      install(guard);
      assert.equal(await ledgerReadiness(db, 'reviews'), 'ready');
      t.diagnostic(
        'Verified all baseline records, original constraints and triggers after reversal, both install orders, partial and changed guard states.',
      );
      await fee.post();
      assert.throws(reverse, /Keep both ledgers/);
      t.diagnostic(
        'Matched one approved fee, rolled back a failed posting and rejected reuse.',
      );
      assert.equal(await reviewRewardsReady(db, rule, now), true);
      await saveControl(db, 'super', {
        key: 'reviewRewards',
        rule,
        reason: 'Verify native points',
        revision: null,
        starts: null,
        currentStart: null,
      });
      // A second Super Admin is available, but the requester can confirm.
      // The first request alone must not make any offers available.
      assert.equal((await readControl(db, 'reviewRewards')).enabled, false);
      const request = (await controlPanel(db)).requests.find(
        (row) => row.change.key === 'reviewRewards',
      );
      assert.ok(request);
      assert.equal(request.actor, 'super');
      const decision = {
        key: 'reviewRewards',
        decision: 'approve',
        id: request.id,
        reason: 'Confirm the funded offer.',
      };
      await saveControl(db, 'super', decision);
      assert.equal((await readControl(db, 'reviewRewards')).enabled, true);
      for (const actor of ['super', 'reviewer']) {
        await assert.rejects(
          saveControl(db, actor, decision),
          /review has ended or changed/i,
        );
      }
      assert.equal(
        (await controlPanel(db)).requests.some((row) => row.id === request.id),
        false,
      );
      assert.equal((await readControl(db, 'reviewRewards')).enabled, true);
      const ids: string[] = [];
      for (const rating of [1, 5, 3]) {
        const item = 'review-' + rating;
        sql(
          format(
            `INSERT INTO orders(id,order_number,customer_id,customer_email,customer_phone,status,locale,policy_version,
      shipping_address_json,item_subtotal_paisa,delivery_charge_paisa,grand_total_paisa,payment_mode,payment_status,created_at,updated_at)
      VALUES(?,?,'other','other@example.test','9811111111','delivered','en-NP','fixture','{}',10000,0,10000,'cod','paid',1,1);
      INSERT INTO order_items(id,order_id,product_id,seller_id,seller_name_snapshot,product_name_snapshot,sku_snapshot,unit_price_paisa,
      quantity,commission_bps,commission_paisa,line_total_paisa,created_at,fulfillment_status)
      VALUES(?,?,'product','seller','Fixture Shop','Fixture product','FIX-SKU',10000,1,900,900,10000,1,'delivered');
      INSERT INTO order_item_status_events(id,order_item_id,from_status,to_status,note,request_id,created_at)
        VALUES(?,?,'dispatched','delivered','Fixture delivery',?,?);`,
            [
              item,
              'ORDER-' + item,
              item,
              item,
              item,
              item,
              item,
              now - 30 * 86400000,
            ],
          ),
        );
        const offer = await reviewOffer(db, 'other', item);
        assert.ok(offer);
        const reviewId = await createProductReview(db, {
          userId: 'other',
          productId: 'product',
          orderItemId: item,
          rating,
          title: '',
          body: '',
          requestId: 'submit-' + item,
          now: Date.now(),
          rewardOffer: JSON.stringify(offer),
        });
        await moderateProductReview(db, {
          reviewId,
          actorId: 'super',
          requestId: 'approve-' + item,
          action: 'publish',
          note: 'Moderated item',
          now: Date.now(),
        });
        ids.push(reviewId);
      }
      const award = (reviewId: string, connection = db) =>
        claimReviewPoints(connection, {
          userId: 'other',
          authSubject: 'other',
          reviewId,
          requestId: 'award-' + reviewId,
          now: Date.now(),
        });
      const first = await award(ids[0]);
      assert.deepEqual(await award(ids[0]), first);
      assert.equal(first.balancePoints, 60);
      const balance = () =>
        sql(
          "SELECT (SELECT SUM(balance_points) FROM loyalty_accounts) balance,issued_points,(SELECT COUNT(*) FROM review_points_awards) awards,(SELECT SUM(issued_points) FROM loyalty_day_issuance) today,(SELECT COUNT(*) FROM notification_messages WHERE related_type='review_points') notices FROM loyalty_config;",
        );
      const before = balance();
      assert.match(before, /60\t60\t1\t60\t1/);
      const priorData = dataDigest();
      let blockedAtCommit = false;
      const stale = adapter((input, headers) => {
        if (!input.includes('INSERT INTO review_points_awards'))
          return sql(input, headers);
        sql(
          'CREATE INDEX fixture_review_drift ON review_points_awards(created_at);',
        );
        try {
          return sql(input, headers);
        } catch (error) {
          blockedAtCommit =
            error instanceof Error &&
            /ERROR 4025 .*operation_transaction_guards/.test(error.message);
          throw error;
        } finally {
          sql('DROP INDEX fixture_review_drift ON review_points_awards;');
        }
      });
      await assert.rejects(award(ids[1], stale));
      assert.equal(blockedAtCommit, true);
      assert.equal(dataDigest(), priorData);
      assert.throws(
        () => sql('UPDATE review_points_awards SET awarded_points=1000;'),
        /review_points_immutable/,
      );
      assert.throws(
        () =>
          sql(
            'INSERT INTO review_points_awards SELECT * FROM review_points_awards;',
          ),
        /review_points_unavailable|Duplicate entry/,
      );
      // A forced failure after the award INSERT must undo every posting. The
      // transaction must leave the ledger, day and customer balance unchanged.
      let rejectedAfterPosting = false;
      const broken = adapter((input, headers) => {
        try {
          return sql(
            input.replace(
              '\nCOMMIT;',
              "\nSIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture_rollback';\nCOMMIT;",
            ),
            headers,
          );
        } catch (error) {
          rejectedAfterPosting =
            error instanceof Error &&
            /ERROR 1644 .*fixture_rollback/.test(error.message);
          throw error;
        }
      });
      await assert.rejects(award(ids[1], broken));
      assert.equal(rejectedAfterPosting, true);
      assert.equal(balance(), before);
      assert.equal(dataDigest(), priorData);
      const second = await award(ids[1]);
      assert.equal(second.awardedPoints, first.awardedPoints);
      assert.match(balance(), /110\t110\t2\t110\t2/);
      await assert.rejects(award(ids[2]));
      const redeemed = await redeemPoints(db, {
        ...claim('native-review-conversion', 1, 'other', Date.now()),
        points: 100,
        formVersionId: 'account.points-redemption-v1',
      });
      assert.equal(redeemed.creditPaisa, 1000);
      const history = await getRewards(db, 'other', Date.now());
      assert.equal(history.balancePoints, 10);
      assert.equal(history.walletBalancePaisa, 1000);
      assert.equal(
        history.history.filter((entry) => entry.kind === 'review_reward')
          .length,
        2,
      );
      assert.equal(
        history.history.filter((entry) => entry.kind === 'daily_claim').length,
        1,
      );
      assert.match(
        sql(
          'SELECT issued_points,redeemed_points,credited_paisa FROM loyalty_config;',
        ),
        /110\t100\t1000/,
      );
      await replay();
      assert.throws(
        () => sql('DELETE FROM review_points_awards;'),
        /review_points_immutable/,
      );
      assert.throws(
        () => sql('UPDATE loyalty_accounts SET balance_points=0;'),
        /loyalty_account_changed/,
      );
      assert.throws(reverse, /Keep both ledgers/);
      fee.checkPrior();
      t.diagnostic(
        'Daily claim, review retry, failure rollback, aggregate budgets and wallet redemption reconciled.',
      );
    }),
);
