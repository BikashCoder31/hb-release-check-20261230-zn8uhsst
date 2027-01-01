import { createContext } from 'react';
import type { BuyerSelection, selectionSummary } from '@/lib/products/buyer-offer-selection';
import type { PublicOfferSet } from '@/lib/products/public-offers';

export type Selection = BuyerSelection & ReturnType<typeof selectionSummary> & {
  set: PublicOfferSet | null;
  choose: (axisId: string, valueId: string) => void;
  clear: () => void;
  nextControl: (node: HTMLButtonElement | HTMLSelectElement | null) => void;
  focusNext: () => void;
  hydrated: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  quantity: number;
  setQuantity: (quantity: number) => void;
};

// Keep one context across independently refreshed price, photo and cart components.
// Each product provider still owns its own selection and quantities.
export const OfferContext = createContext<Selection | null>(null);
