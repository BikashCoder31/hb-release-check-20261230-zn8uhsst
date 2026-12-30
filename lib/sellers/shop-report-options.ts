export const shopConcerns = {
  misleading: 'The shop gives false information',
  unsafe: 'An item may be unsafe',
  copied: 'The shop uses someone else’s work',
  payment: 'The shop asked me to pay outside Hastabazaar',
  abuse: 'The shop shared harmful content',
} as const;

export const reviewOutcomes = {
  clear: 'I checked and found no issue',
  referred: 'I passed this on to the seller review team',
} as const;
