export const countLabel = (label: string, count?: number) =>
  count === undefined ? label : label + ' (' + count + ')';

export function catalogueLabel(row: {
  nameEn: string;
  nameNe?: string | null;
  total?: number;
}) {
  return countLabel(row.nameEn, row.total);
}

export function withCounts<T extends { slug: string }>(
  rows: readonly T[],
  totals?: Record<string, number>,
) {
  return rows.map((row) =>
    totals ? { ...row, total: totals[row.slug] ?? 0 } : row,
  );
}
