export type UpgradeDraft = {
  legalName: string;
  registrationAuthority: string;
  taxMode: 'PAN' | 'BOTH' | 'VAT';
};
export type UpgradeQuote = {
  path: 'self' | 'assisted';
  price: number;
  waived: boolean;
  due: number;
  revision: string | null;
  helperId: string | null;
  helperName: string | null;
};
export type OwnerUpgradeOptions = {
  quote: UpgradeQuote;
  quoteKey: string;
  help: {
    reviewers?: { id: string; name: string }[];
    name: string | null;
    available: boolean;
    granted: boolean;
    revision: string | null;
    draft: UpgradeDraft | null;
    assistedPrice: number;
    selfPrice: number;
  };
};
export type StaffUpgradeHelp = { revision: string; draft: UpgradeDraft | null };
export const upgradeFeeText = (quote: UpgradeQuote) =>
  (quote.path === 'assisted' ? 'Staff help' : 'Self-service') +
  ' · ' +
  (quote.waived
    ? 'Fee waived'
    : quote.due
      ? 'NPR ' + (quote.due / 100).toFixed(2)
      : 'Free');
