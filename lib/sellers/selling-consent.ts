/** Short labels for the exact offer on screen. Never rewrite a signed snapshot. */
export function sellingConsent(company: string, retentionBps: number) {
  const share = (10_000 - retentionBps) / 100;
  return `I have read and accept the selling terms with ${company}, including my ${share}% share of each eligible sale.`;
}

export const registeredConsent =
  'I have read and accept the seller agreement and the commission rate shown above.';
