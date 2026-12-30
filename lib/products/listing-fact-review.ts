import { readControl, showControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import {
  checkableFacts,
  factCheckIssue,
  type FactCheck,
} from './checked-facts';
import { offerGuard, OfferError } from './offer-support';
import type { IntakeSnapshot } from './intake-workspace';

class FactPermissionError extends OfferError {
  constructor(message: string) {
    super(message, 403);
  }
}

type FactSource = { productId: string; draftId: string; ownerId: string };

// The submitted draft must still belong to the shop selling this product.
// The reviewer may also be that owner, but needs current Super Admin access.
const matchedSource = `EXISTS(SELECT 1 FROM products p
  JOIN seller_profiles s ON s.id=p.seller_id
  JOIN product_publication_links l ON l.product_id=p.id
  JOIN product_intake_drafts d ON d.id=l.draft_id AND d.seller_id=s.id
  WHERE p.id=? AND d.id=? AND d.owner_id=? AND s.user_id=d.owner_id)`;
const sourceValues = (candidate: FactSource) =>
  [candidate.productId, candidate.draftId, candidate.ownerId];

export async function canVerifyListingFacts(
  db: D1Database,
  actor: string,
  candidate: FactSource,
) {
  if (!(await showControl(db, 'verifyListingFacts'))) return false;
  try {
    await staffMutationGuard(
      db,
      actor,
      'product.review',
      FactPermissionError,
      'super_admin',
    );
    return Boolean(
      await db
        .prepare('SELECT 1 WHERE ' + matchedSource)
        .bind(...sourceValues(candidate))
        .first(),
    );
  } catch (error) {
    if (error instanceof FactPermissionError) return false;
    throw error;
  }
}

type CheckedMaterials = {
  checkedMaterials: string[];
  checkedMaterialText: string;
};
export async function reviewListingFacts(
  db: D1Database,
  actor: string,
  candidate: FactSource,
  snapshot: IntakeSnapshot,
  facts: FactCheck | undefined,
  approved: boolean,
  currentPublicationId: string | null,
) {
  const guards: D1PreparedStatement[] = [];
  if (facts !== undefined) {
    const issue = factCheckIssue(facts, snapshot);
    if (issue) throw new OfferError(issue, 400);
    // A publisher can only complete the exact recorded checks. The switch
    // stops new attestations without cancelling a separate prior approval.
    if (!approved) {
      const authority = await staffMutationGuard(
        db,
        actor,
        'product.review',
        FactPermissionError,
        'super_admin',
      );
      const control = await readControl(db, 'verifyListingFacts');
      if (!control.enabled)
        throw new OfferError(
          'New checks are paused. Refresh before approving this item.',
        );
      if (
        !(await db
          .prepare('SELECT 1 WHERE ' + matchedSource)
          .bind(...sourceValues(candidate))
          .first())
      )
        throw new FactPermissionError(
          'The shop or product changed. Open the latest submission to check the proof.',
        );
      guards.push(
        ...authority.statements,
        ...control.guards(),
        ...offerGuard(db, matchedSource, sourceValues(candidate)),
      );
    }
  }
  let record: CheckedMaterials | undefined;
  const { materials, text } = checkableFacts(snapshot);
  if (facts?.materials) {
    record = { checkedMaterials: materials, checkedMaterialText: text };
  } else if (
    snapshot.priceRequest &&
    currentPublicationId &&
    materials.length
  ) {
    // Price-only requests are based on the current frozen public version.
    // A normal edit needs a new check even when the wording looks the same.
    const current = await db
      .prepare(
        'SELECT review_json AS review FROM product_publication_decisions WHERE id=?',
      )
      .bind(currentPublicationId)
      .first<{ review: string }>();
    const prior =
      current && (JSON.parse(current.review) as Partial<CheckedMaterials>);
    if (
      prior?.checkedMaterialText === text &&
      JSON.stringify(prior.checkedMaterials) === JSON.stringify(materials)
    )
      record = { checkedMaterials: materials, checkedMaterialText: text };
  }
  return { guards, record };
}
