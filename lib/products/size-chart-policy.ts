import { readControl } from '../control-centre/access';
import { CategoryContractError } from './category-contracts';
import { chartPhoto } from './size-chart';

export class SizeChartPausedError extends CategoryContractError {}
export const chartPaused = 'Size chart photos are off for this shop. Remove the new chart to continue, or ask a Super Admin to turn them on.';

/** New use needs current permission. An unchanged approved chart may carry
 * forward with a price or stock change while hidden. The caller also guards
 * the publication head that supplied the current approval. */
export async function sizeChartGuards(db: D1Database, sellerId: string, mediaIds: readonly string[], approvalId?: string | null) {
  const chart = chartPhoto(mediaIds);
  if (!chart) return [];
  if (approvalId) {
    const current = await db.prepare('SELECT public_json AS facts FROM product_publication_decisions WHERE id=?')
      .bind(approvalId).first<{ facts: string }>();
    if (current?.facts && chartPhoto(JSON.parse(current.facts).mediaIds ?? []) === chart) return [];
  }
  const control = await readControl(db, 'sizeChartImages', sellerId);
  if (!control.enabled) throw new SizeChartPausedError(chartPaused);
  return control.guards();
}
