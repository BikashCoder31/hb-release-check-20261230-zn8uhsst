import test from 'node:test';
import assert from 'node:assert/strict';
import {
  companyApprovalFixture,
  startSecondReview,
  submitSecondProduct,
} from './helpers/company-approval-fixture';
import { reviewSellerApplication } from '../lib/db/repositories/seller-applications';
import { firstOpeningPreview } from '../lib/managed-commerce/first-opening';
import { getSellerReadiness } from '../lib/sellers/readiness';
import {
  getProductPublicationReview,
  reviewProductPublication,
} from '../lib/products/publication';
import { getPublicOfferSet } from '../lib/products/public-offers';
import { confirmOfferStock } from '../lib/products/offer-inventory';
import { reviewProduct } from '../lib/db/repositories/products';
import { uploadManagedClearanceEvidence } from '../lib/managed-commerce/live-clearance-evidence';

type Fixture = Awaited<ReturnType<typeof companyApprovalFixture>>;
async function setup(f: Fixture, upload = false) {
  const { companyReview } = await f.review();
  const scopeDigest = companyReview.scopeDigest;
  assert.ok(scopeDigest);
  const now = Date.now();
  const source = upload
    ? {
        evidenceId: (
          await uploadManagedClearanceEvidence(
            f.db,
            f.bucket,
            f.ctx('fictional-company-file'),
            {
              sellerId: f.sellerId,
              materialScopeDigest: scopeDigest,
            },
            f.externalFile(),
          )
        ).id,
      }
    : { originalOnFileConfirmed: true };
  await f.run(f.sellerId, 'approve_company', 'fictional-approval', {
    ...source,
    scopeDigest,
    issuer: 'Fictional reviewer',
    externalReference: 'FICTIONAL-INDIVIDUAL-MAKERS',
    issuedAt: now - 10000,
    effectiveFrom: now - 5000,
    validUntil: null,
    eligibility: 'Fictional individuals supplying goods to the company.',
    reason: 'Completed external review held by the fictional company.',
    externalAuthenticityConfirmed: true,
    individualModelConfirmed: true,
    invoiceIssuerConfirmed: true,
  });
  const application = await startSecondReview(f);
  const preview = await firstOpeningPreview(
    f.db,
    'reviewer',
    application.sellerId,
    Date.now(),
  );
  assert.ok(preview);
  const firstOpening = {
    scopeDigest: preview.scopeDigest,
    approvalId: preview.approvalId,
    supplierRegistrationTaxAssessmentConfirmed: true,
    ownershipConfirmed: true,
    payoutBeneficiaryConfirmed: true,
    termsLocation: 'Private fictional company agreement file',
  };
  return { application, firstOpening };
}

function counts(f: Fixture) {
  const counts = f.sqlite
    .prepare(`SELECT
    (SELECT COUNT(*) FROM managed_live_clearances) AS clearances,
    (SELECT COUNT(*) FROM managed_live_activation_decisions) AS openings,
    (SELECT COUNT(*) FROM orders) AS orders,
    (SELECT COUNT(*) FROM managed_live_invoice_numbers) AS issued,
    (SELECT next_number FROM managed_live_invoice_series LIMIT 1) AS next`)
    .get()!;
  assert.equal(counts.orders, 0);
  assert.equal(counts.issued, 0);
  assert.equal(counts.next, 1);
  return [counts.clearances, counts.openings];
}

for (const mode of ['manual', 'automatic', 'later'] as const) {
  void test(
    mode +
      ' individual shop keeps a manual product decision and opens only when requested and published',
    async () => {
      const f = await companyApprovalFixture();
      try {
        const { application, firstOpening } = await setup(f, mode === 'later');
        const { sellerId } = application;
        await reviewSellerApplication(f.db, {
          ...application,
          ...(mode === 'manual' ? {} : { firstOpening }),
          now: Date.now(),
        });
        const pending = await f.review(sellerId);
        assert.equal(pending.opening, mode === 'manual' ? 'manual' : 'planned');
        assert.equal(pending.published, false);
        const { candidate, input } = await submitSecondProduct(f);
        assert.equal(
          candidate.presentation.firstOpening,
          mode === 'manual' ? 'manual' : 'planned',
        );
        assert.deepEqual(counts(f), [0, 0]);
        assert.equal((await f.review(sellerId)).enabled, false);
        let decision: Parameters<typeof reviewProductPublication>[2] = input;
        let revision = candidate.revision;
        if (mode === 'later') {
          const result = await reviewProductPublication(
            f.db,
            f.ctx('approve-for-later', String(revision)),
            {
              ...input,
              action: 'approve_only',
            },
            undefined,
            f.bucket,
          );
          assert.equal(result.outcome, 'approved');
          assert.deepEqual(counts(f), [0, 0]);
          decision = {
            ...input,
            action: 'publish_approved',
            expectedCaseRevision: String(result.caseRevision),
            checks: null,
          };
          revision = result.revision;
        }
        const ctx = f.ctx('publish-manually', String(revision));
        const publish = () =>
          reviewProductPublication(f.db, ctx, decision, undefined, f.bucket);
        const result = await publish();
        assert.equal(result.outcome, 'published');
        assert.deepEqual(await publish(), result);
        const active = mode !== 'manual';
        const review = await f.review(sellerId);
        assert.equal(review.enabled, active, JSON.stringify(review.blockers));
        assert.equal(
          (await getSellerReadiness(f.db, sellerId)).newOrders,
          active,
        );
        assert.equal(
          (await getPublicOfferSet(f.db, result.productId))?.orderable,
          active,
        );
        const after = await getProductPublicationReview(
          f.db,
          'reviewer',
          input.caseId,
        );
        assert.equal(after.presentation.listing?.canOrder, active);
        assert.equal(after.presentation.firstOpening, active ? null : 'manual');
        if (active) {
          assert.equal(
            review.clearance?.companyApprovalId,
            firstOpening.approvalId,
          );
          assert.match(
            review.evidence[0].reason,
            /Private fictional company agreement file/,
          );
          assert.equal((await f.review()).enabled, false);
        }
        assert.deepEqual(counts(f), active ? [1, 1] : [0, 0]);
      } finally {
        f.dispose();
      }
    },
  );
}

void test('older listings must also be manually approved and published from the staff form before automatic opening', async () => {
  const f = await companyApprovalFixture();
  try {
    const { application, firstOpening } = await setup(f);
    await reviewSellerApplication(f.db, {
      ...application,
      firstOpening,
      now: Date.now(),
    });
    f.sqlite
      .exec(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,inventory_quantity,producer,materials,preparation_days,status,created_at,updated_at)
      VALUES ('old-cup','second-maker','cups','older-cup','OLDER-CUP','Fictional cup','One older cup',30000,5,'Second maker','Clay',1,'under_review',1,1);
      INSERT INTO product_media(id,product_id,object_key,original_name,mime_type,size_bytes,alt_en,sort_order,created_at)
      VALUES('old-photo','old-cup','legacy/fictional-cup.png','fictional-cup.png','image/png',100,'Fictional cup',0,1);
      INSERT INTO form_config_versions(id,form_id,version,revision,status,config_json,reason,created_by,created_at,updated_by,updated_at,published_by,published_at,last_request_id)
      VALUES ('review-v1','staff.product-review',1,1,'published','{"formId":"staff.product-review","fields":[]}','Fixture','reviewer',1,'reviewer',1,'reviewer',1,'fixture-form')`);
    const input = {
      productId: 'old-cup',
      actorId: 'reviewer',
      reason: 'Check and publish an existing fictional cup.',
      form: {
        versionId: 'review-v1',
        answers: {
          formId: 'staff.product-review' as const,
          version: 1,
          answers: [],
        },
      },
    };
    assert.equal(
      await reviewProduct(
        f.db,
        {
          ...input,
          action: 'approve',
          requestId: 'older-approval',
          now: Date.now(),
        },
        f.bucket,
      ),
      'approved',
    );
    assert.deepEqual(counts(f), [0, 0]);
    assert.equal(
      await reviewProduct(
        f.db,
        {
          ...input,
          action: 'publish',
          requestId: 'older-publication',
          now: Date.now(),
        },
        f.bucket,
      ),
      'published',
    );
    assert.deepEqual(counts(f), [1, 1]);
    assert.ok((await f.review(application.sellerId)).enabled);
  } finally {
    f.dispose();
  }
});

void test('automatic opening needs an explicit current shop decision and all three confirmations', async () => {
  const f = await companyApprovalFixture();
  try {
    const { application, firstOpening } = await setup(f);
    for (const edit of [
      { ownershipConfirmed: false },
      { supplierRegistrationTaxAssessmentConfirmed: false },
      { payoutBeneficiaryConfirmed: 'true' },
      { termsLocation: '  ' },
      { termsLocation: 'one\ntwo lines' },
      { approvalId: 'old-review' },
      { scopeDigest: '0'.repeat(64) },
      { enable: true },
    ]) {
      await assert.rejects(
        reviewSellerApplication(f.db, {
          ...application,
          now: Date.now(),
          firstOpening: { ...firstOpening, ...edit },
        }),
      );
    }
    assert.deepEqual(counts(f), [0, 0]);
    assert.equal(
      (await f.review(application.sellerId)).scope.seller.stage,
      'under_review',
    );
    await f.changeFee(1400);
    await assert.rejects(
      reviewSellerApplication(f.db, {
        ...application,
        now: Date.now(),
        firstOpening,
      }),
      /changed/,
    );
    assert.deepEqual(counts(f), [0, 0]);
  } finally {
    f.dispose();
  }
});

for (const block of [
  'out-of-stock',
  'stock-unconfirmed',
  'review-withdrawn',
  'terms-changed',
  'storage-offline',
  'missing-approval',
  'reviewer-disabled',
  'product-staff',
] as const) {
  void test(
    'first publication does not turn on orders with ' + block,
    async () => {
      const f = await companyApprovalFixture();
      try {
        const { application, firstOpening } = await setup(f);
        await reviewSellerApplication(f.db, {
          ...application,
          firstOpening,
          now: Date.now(),
        });
        const { candidate, input } = await submitSecondProduct(
          f,
          block !== 'stock-unconfirmed',
        );
        if (block === 'out-of-stock') {
          const item = f.sqlite
            .prepare(
              'SELECT s.offer_id AS id,s.revision FROM offer_stock s JOIN product_offer_identities i ON i.id=s.offer_id WHERE i.product_id=?',
            )
            .get(candidate.productId)!;
          await confirmOfferStock(
            f.db,
            {
              ...f.ctx(
                'correct-stock-before-publication',
                String(item.revision),
              ),
              actorId: 'second-owner',
            },
            {
              offerId: String(item.id),
              available: 0,
              independentStockConfirmed: true,
              reason: 'No units remain before publication.',
            },
          );
        }
        if (block === 'review-withdrawn')
          await f.run(f.sellerId, 'revoke_company', 'withdraw-test-review', {
            approvalId: firstOpening.approvalId,
            withdrawalConfirmed: true,
            reason:
              'Withdraw this fictional company review before any shop can use it.',
          });
        if (block === 'terms-changed') await f.changeFee(1500);
        if (block === 'terms-changed' || block === 'review-withdrawn') {
          assert.equal(
            (await f.review(application.sellerId)).opening,
            'recheck',
          );
          assert.equal(
            (await getProductPublicationReview(f.db, 'reviewer', input.caseId))
              .presentation.firstOpening,
            'recheck',
          );
        }
        if (block === 'missing-approval')
          f.sqlite
            .prepare(
              'UPDATE seller_profiles SET review_request_id=NULL WHERE id=?',
            )
            .run(application.sellerId);
        let actorId = 'reviewer';
        if (block === 'product-staff') {
          f.sqlite
            .exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at)
       VALUES('publisher','publisher','publisher@local.hastabazaar.test','Publisher','active',1,1);
       INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('publisher','admin',1);
       INSERT INTO staff_permission_profiles(user_id,permissions_json,version,updated_by,updated_at)
       VALUES ('publisher','["job.products"]',1,'reviewer',1)`);
          actorId = 'publisher';
          assert.equal(
            (await getProductPublicationReview(f.db, actorId, input.caseId))
              .presentation.firstOpening,
            'ask_admin',
          );
        }
        if (block === 'reviewer-disabled') {
          f.sqlite
            .exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at)
       VALUES('publisher','publisher','publisher@local.hastabazaar.test','Publisher','active',1,1);
       INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('publisher','super_admin',1);
       UPDATE users SET status='disabled' WHERE id='reviewer'`);
          actorId = 'publisher';
        }
        const ctx = {
          ...f.ctx('publish-after-change', String(candidate.revision)),
          actorId,
        };
        const result = await reviewProductPublication(
          f.db,
          ctx,
          input,
          undefined,
          block === 'storage-offline'
            ? ({
                get: async () => {
                  throw new Error('Unavailable');
                },
              } as unknown as R2Bucket)
            : f.bucket,
        );
        assert.equal(result.outcome, 'published');
        assert.deepEqual(counts(f), [0, 0]);
        assert.equal(
          (await getPublicOfferSet(f.db, result.productId))?.orderable,
          false,
        );
      } finally {
        f.dispose();
      }
    },
  );
}

void test('turning off automatic opening invalidates the prior preview and preserves manual approval', async () => {
  const f = await companyApprovalFixture();
  try {
    const { application, firstOpening } = await setup(f);
    const { saveControl } = await import('../lib/control-centre/management');
    await saveControl(f.db, 'reviewer', {
      key: 'opening', revision: null, currentStart: null, starts: null,
      reason: 'Use manual approval for now', rule: { mode: 'off', shops: [], checks: [] },
    });
    assert.equal(await firstOpeningPreview(f.db, 'reviewer', application.sellerId, Date.now()), null);
    await assert.rejects(reviewSellerApplication(f.db, { ...application, firstOpening }), /Automatic opening is off/);
    await reviewSellerApplication(f.db, application);
    assert.equal((await f.review(application.sellerId)).enabled, false);
    assert.deepEqual(counts(f), [0, 0]);
  } finally {
    f.dispose();
  }
});
