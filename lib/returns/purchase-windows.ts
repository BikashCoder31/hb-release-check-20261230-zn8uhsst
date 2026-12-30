import { readControl } from '../control-centre/access';
import { offerGuard } from '../products/offer-support';
import { parseReturnPolicySnapshot } from './validation';
import { returnWindows, standardWindows } from './windows';

// Only new purchases follow the current setting. A replacement continues an
// existing sale, even if support is completing it after a scheduled change.
export async function purchaseWindows(
  db: D1Database,
  originalOrderId?: string,
  at = Date.now(),
) {
  if (originalOrderId !== undefined) {
    const row = await db
      .prepare(
        'SELECT return_policy_snapshot_json AS policy FROM orders WHERE id=?',
      )
      .bind(originalOrderId)
      .first<{ policy: string }>();
    if (!row?.policy)
      throw new Error(
        'Check the original return times before replacing this order.',
      );
    return {
      windows: returnWindows(parseReturnPolicySnapshot(row.policy)),
      guards: () =>
        offerGuard(
          db,
          'EXISTS(SELECT 1 FROM orders WHERE id=? AND HEX(return_policy_snapshot_json)=HEX(?))',
          [originalOrderId, row.policy],
        ),
    };
  }
  const { setting, enabled, guards } = await readControl(
    db,
    'returnExtensions',
    null,
    at,
  );
  return {
    windows: enabled ? setting.rule.returnWindows! : standardWindows,
    guards,
  };
}

// A browsing page can always show the published minimums. Checkout must
// confirm the exact times and recheck them in the transaction before sale.
export async function displayWindows(db: D1Database) {
  try {
    return (await purchaseWindows(db)).windows;
  } catch {
    return standardWindows;
  }
}
