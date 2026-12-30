import assert from 'node:assert/strict';
import { seedIncentiveCustomer } from './incentive-db';
import { publishForm, claim } from './loyalty-fixture';
import { claimDailyPoints } from '../../lib/db/repositories/loyalty';

// Start both engines with a previously issued credit. Its receipt must
// remain replayable even after the posting guards have been replaced.
export async function previousDailyClaim(db: D1Database) {
  for (const actor of ['other', 'super'])
    await seedIncentiveCustomer(db, actor);
  for (const form of [
    'account.daily-reward',
    'account.points-redemption',
    'staff.loyalty-settings',
  ])
    await publishForm(db, form);
  await db
    .prepare(
      "INSERT INTO user_roles(user_id,role,assigned_at) VALUES('super','super_admin',1)",
    )
    .run();
  await db
    .prepare(`INSERT INTO loyalty_revisions(revision,enabled,daily_points,points_per_block,credit_paisa_per_block,starts_at,ends_at,
     daily_budget_points,lifetime_budget_points,created_by,request_id,reason,form_version_id,created_at)
     VALUES(1,1,10,100,1000,0,253402300799999,1000,10000,'super','loyalty-live','Fixture','staff.loyalty-settings-v1',1)`)
    .run();
  await db
    .prepare('UPDATE loyalty_config SET current_revision=1,paused=0')
    .run();
  const input = claim('daily-before-reviews', 1, 'other', Date.now());
  const previous = await claimDailyPoints(db, input);
  assert.equal(previous.balancePoints, 10);
  return async () =>
    assert.deepEqual(await claimDailyPoints(db, input), previous);
}
