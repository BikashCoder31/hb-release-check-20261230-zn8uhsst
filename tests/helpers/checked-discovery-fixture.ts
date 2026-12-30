import type { TestContext } from 'node:test';
import {
  saveProductWorkspace,
  submitProductIntake,
} from '../../lib/products/intake-workspace';
import {
  getProductPublicationReview,
  reviewProductPublication,
} from '../../lib/products/publication';
import { productPublicationDraftFixture } from './product-publication-fixture';
import { readyRegisteredSeller } from './ready-registered-seller';

export async function checkedDiscoveryFixture(t: TestContext) {
  const f = await productPublicationDraftFixture(
    '',
    Date.now() - 60_000,
    true,
    undefined,
    [],
    {
      materials: 'Clay, Wood, Clay',
      countryOfOrigin: 'Nepal',
      producer: 'Sample kiln',
    },
  );
  t.after(() => f.dispose());
  await readyRegisteredSeller(f, true);
  const attached = await saveProductWorkspace(
    f.db,
    {
      ...f.ctx,
      requestId: 'evidence-added',
      expectedRevision: String(f.attached.revision),
      now: f.now + 3,
    },
    {
      ...f.input,
      privateReview: {
        originEvidenceReference: 'Fictional private certificate',
      },
    },
  );
  const { caseId } = await submitProductIntake(
    f.db,
    {
      ...f.ctx,
      requestId: 'submit-evidence',
      expectedRevision: String(attached.revision),
      now: f.now + 4,
    },
    {
      draftId: attached.id,
      versionId: attached.versionId,
      intent: 'review',
      note: '',
    },
  );
  const review = await getProductPublicationReview(f.db, 'reviewer', caseId);
  const input = {
    caseId,
    versionId: review.candidate.versionId,
    expectedCaseRevision: String(review.caseRevision),
    action: 'approve_and_publish' as const,
    reason: 'Check the fictional submitted item and its proof.',
    checks: {
      sameItem: true,
      accurateCover: true,
      eligibilityEvidence: [],
      facts: {
        materials: true,
        origin: true,
        reference: 'Private receipt 192',
      },
    },
  };
  const ctx = {
    actorId: 'reviewer',
    requestId: 'approve-item',
    expectedRevision: String(review.revision),
    now: f.now + 5,
  };
  const publish = () => reviewProductPublication(f.db, ctx, input);
  return {
    ...f,
    caseId,
    review,
    ctx,
    publish,
    decision: input,
    productId: review.productId,
  };
}
