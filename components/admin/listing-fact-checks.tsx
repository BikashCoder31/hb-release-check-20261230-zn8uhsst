'use client';

import {
  checkableFacts,
  factCheckIssue,
  type FactCheck,
} from '@/lib/products/checked-facts';
import type { IntakeSnapshot } from '@/lib/products/intake-workspace';

export function ListingFactChecks({
  snapshot,
  value,
  onChange,
}: {
  snapshot: IntakeSnapshot;
  value: FactCheck;
  onChange: (next: FactCheck) => void;
}) {
  const { origin, materials } = checkableFacts(snapshot);
  const needed = value.origin || value.materials;
  const issue = needed && factCheckIssue(value, snapshot);
  return (
    <details className="min-w-0 rounded-lg border px-3 text-sm wrap-anywhere">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Verify origin and materials (optional)
      </summary>
      <p>
        Check the proof for this exact item. After publication, shoppers can
        find it by the details you verify.
        {snapshot.priceRequest
          ? ' Price changes keep earlier checks.'
          : ' This approval replaces earlier checks.'}
      </p>
      {origin ? (
        <>
          <label className="flex min-h-11 items-center gap-2 font-semibold">
            <input
              type="checkbox"
              checked={value.origin}
              className="size-5 shrink-0"
              onChange={(event) =>
                onChange({ ...value, origin: event.target.checked })
              }
            />
            I checked where this item was made · {origin}
          </label>
          <p>
            Seller’s proof · {snapshot.privateReview.originEvidenceReference}
          </p>
        </>
      ) : (
        <p className="my-2">
          To check the origin, ask the seller for the country and proof.
        </p>
      )}
      {materials.length ? (
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input
            type="checkbox"
            checked={value.materials}
            className="size-5 shrink-0"
            onChange={(event) =>
              onChange({ ...value, materials: event.target.checked })
            }
          />
          I checked every material · {materials.join(', ')}
        </label>
      ) : (
        <p className="my-2">
          To check materials, ask the seller to list them with commas.
        </p>
      )}
      {needed && (
        <label className="mb-2 block font-semibold">
          Private proof reference
          <input
            className="mt-1 block min-h-11 w-full min-w-0 rounded-lg border px-2 font-normal"
            maxLength={300}
            value={value.reference}
            onChange={(event) =>
              onChange({ ...value, reference: event.target.value })
            }
          />
        </label>
      )}
      {issue && <p className="mb-2 text-[#A8232E]">{issue}</p>}
    </details>
  );
}
