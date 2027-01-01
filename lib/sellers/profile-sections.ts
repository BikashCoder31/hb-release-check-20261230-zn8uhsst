// Keep dashboard links and the shop workspace in sync. Optional sections are
// provided by the server only after checking seller access.
export const profileSections = [
  { id: 'shop-details', name: 'Shop details', hint: 'Name, photos and story' },
  {
    id: 'contacts',
    name: 'Contact details',
    hint: 'Phone, email and addresses',
  },
  {
    id: 'corrections',
    name: 'Urgent fixes',
    hint: 'Wrong or private information',
  },
  { id: 'history', name: 'Review history', hint: 'Decisions and past answers' },
  { id: 'workshop', name: 'Workshop', hint: 'Your private location' },
  { id: 'holiday', name: 'Holiday mode', hint: 'Pause or resume new orders' },
] as const;
export type ProfileSection = (typeof profileSections)[number]['id'];
export function isOpenCorrection(item: { status: string }) {
  return ['authorized', 'clarification', 'requested'].includes(item.status);
}
export const shopShortcuts = profileSections.filter(
  (section) => section.id !== 'workshop' && section.id !== 'holiday',
);
