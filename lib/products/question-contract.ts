// Only reviewed pairs from this list can appear in public. Never interpolate a
// private message, shop name or quote. Change the key when changing the text.
export const publicPairs = {
  wrapYes1: [
    'Can I ask for gift wrapping?',
    'Yes. Ask the shop about wrapping before you order.',
  ],
  wrapNo1: [
    'Can I ask for gift wrapping?',
    'This item comes in standard packaging only.',
  ],
  variation1: [
    'Will every piece look the same?',
    'Handmade pieces may vary slightly in colour or shape.',
  ],
  customYes1: [
    'Can I request a change?',
    'Ask the shop about custom work before you order.',
  ],
  customNo1: [
    'Can I request a change?',
    'Only the listed options are available.',
  ],
  sizes1: [
    'Can I request another size?',
    'Ask the shop which sizes it can make.',
  ],
  batch1: [
    'Can I ask about a larger order?',
    'The shop can check larger quantities on request.',
  ],
  careDry1: ['How can I clean it?', 'Wipe it gently with a soft, dry cloth.'],
  careWash1: [
    'How can I clean it?',
    'Wash it gently by hand and let it air dry.',
  ],
} as const;
export type Pair = keyof typeof publicPairs;
export const topics = {
  question: 'Product question',
  custom: 'Custom work',
  bulk: 'Bulk quote',
} as const;
export type Topic = keyof typeof topics;
export type Reader = 'customer' | 'seller' | 'staff';
export type QuestionCard = {
  productId: string;
  version: string;
  quotes: boolean;
  own: boolean;
  approved: Pair[];
};
export type Production = {
  stage:
    | 'offered'
    | 'requested'
    | 'making'
    | 'change'
    | 'quality'
    | 'checked'
    | 'closed'
    | 'expired';
  design: string;
  pending?: { by: 'customer' | 'seller'; design: string };
  agreed?: {
    item: string;
    order: string;
    sku: string;
    amount: number;
    deadline: number;
  };
  responseHours?: number;
  changes: number;
};
export type ProductionView = {
  responseHours?: number;
  work?: Production;
  open: boolean;
  choices?: { id: string; order: string; sku: string; amount: number }[];
};
export type QuestionItem = {
  production?: ProductionView;
  id: string;
  revision: string;
  at: number;
  name: string;
  topic: Topic;
  message?: string;
  quantity?: number;
  reply?: string | null;
  estimate?: number | null;
  pair: Pair | null;
  status:
    | 'private'
    | 'proposed'
    | 'pending'
    | 'published'
    | 'withdrawn'
    | 'rejected';
  canShare: boolean;
  reviewHref?: string;
};
export type QuestionPage = {
  items: QuestionItem[];
  page: number;
  more: boolean;
};
