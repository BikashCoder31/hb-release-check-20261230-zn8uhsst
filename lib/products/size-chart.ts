/**
 * Reserve a separate server-generated ID for the chart. Its role travels with
 * the immutable upload through old and new workspace versions and publication
 * media. No client flag can relabel an ordinary attachment or a retained chart.
 */
export const chartPrefix = 'sizechart_';
export function isSizeChart(id: string | null | undefined) {
  return typeof id === 'string' && id.toLowerCase().startsWith(chartPrefix);
}

export function chartPhoto(ids: readonly string[]) {
  return ids.find(isSizeChart);
}

export function productPhotos(ids: readonly string[]) {
  return ids.filter(id => !isSizeChart(id));
}

export function sizeChartIssue(ids: readonly string[], offers: readonly { mediaId?: string | null }[]) {
  if (ids.filter(isSizeChart).length > 1) return 'Choose one size chart photo for this product.';
  if (offers.some(row => isSizeChart(row.mediaId))) return 'Choose a product photo for each option. The size chart stays separate.';
  return null;
}
