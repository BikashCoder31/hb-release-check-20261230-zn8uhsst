import { completeVersionFixture } from './complete-version-fixture';
import { ensureReviewTask } from '../../lib/workflows/review-tasks';

export async function reviewHandoverFixture() {
  const f = await completeVersionFixture(Date.now());
  try {
    f.sqlite
      .exec(`UPDATE seller_participation_profiles SET application_stage='submitted' WHERE seller_id='maker';
     UPDATE staff_permission_profiles SET permissions_json='["seller.application.review"]' WHERE user_id='delegate';
     INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at)
       VALUES('observer','observer','observer@local.hastabazaar.test','Fictional observer','active',1,1);
     INSERT INTO user_roles(user_id,role,assigned_at) VALUES('observer','admin',1);
     INSERT INTO staff_permission_profiles(user_id,permissions_json,updated_by,updated_at)
       VALUES('observer','["product.review"]','reviewer',1);`);
    const taskId = await ensureReviewTask(f.db, {
      sourceType: 'seller_application',
      sourceId: 'maker',
      now: f.now,
    });
    return { ...f, taskId };
  } catch (error) {
    f.dispose();
    throw error;
  }
}
