// Only packing choices with no change to price, contents or destination belong here.
export const packingChoices = {
  plain: 'Use plain outer wrapping',
  separate: 'Wrap each item on its own inside the parcel',
  paper: 'Use paper instead of plastic where safe',
};
export const packingReasons = {
  materials: 'The shop does not have the right wrapping.',
  safety: 'The items need their usual wrapping to travel safely.',
  courier: 'The courier needs the original packing.',
  timing: 'There is not enough time before pickup.',
  cost: 'The shop cannot make this change for free.',
};
export type PackingChoice = keyof typeof packingChoices;
export type PackingReason = keyof typeof packingReasons;
export type PackingRole = 'customer' | 'seller' | 'staff';
export type PackingAction =
  | 'ask'
  | 'offer'
  | 'confirm'
  | 'expire'
  | 'withdraw'
  | 'decline';
export type PackingRecord = {
  id: string;
  action: PackingAction;
  choice: PackingChoice;
  reason?: PackingReason;
  at: number;
  expiresAt?: number;
};
export type PackingView = {
  sellerId: string;
  previous: PackingRecord | null;
  totalPaisa?: number;
  canAsk: boolean;
  responseHours?: number;
  blocked: boolean;
  cancelled: boolean;
};
export const packingOpen = (action: PackingAction | undefined) =>
  action === 'ask' || action === 'offer';

// A confirmed instruction belongs to this shipment. An offer or a withdrawn
// request never replaces that obligation.
export function canRequestPacking(action?: PackingAction) {
  return (
    !action ||
    action === 'withdraw' ||
    action === 'decline' ||
    action === 'expire'
  );
}

export function canAnswerPacking(
  current: PackingAction | null,
  next: PackingAction,
) {
  switch (next) {
    case 'expire':
      return false;
    case 'ask':
      return canRequestPacking(current ?? undefined);
    case 'offer':
      return current === 'ask';
    case 'confirm':
      return current === 'offer';
    case 'decline':
    case 'withdraw':
      return packingOpen(current ?? undefined);
  }
}
