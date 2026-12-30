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

const independent =
  'EXISTS(SELECT 1 FROM products p JOIN seller_profiles s ON s.id=p.seller_id WHERE p.id=? AND s.user_id<>?)';

export async function canVerifyListingFacts(
  db: D1Database,
  actor: string,
  productId: string,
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
        .prepare('SELECT 1 WHERE ' + independent)
        .bind(productId, actor)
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
  candidate: {
    productId: string;
    ownerId: string;
  },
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
        candidate.ownerId === actor ||
        !(await db
          .prepare('SELECT 1 WHERE ' + independent)
          .bind(candidate.productId, actor)
          .first())
      )
        throw new FactPermissionError(
          'A different Super Admin must check these details.',
        );
      guards.push(
        ...authority.statements,
        ...control.guards(),
        ...offerGuard(db, independent, [candidate.productId, actor]),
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
