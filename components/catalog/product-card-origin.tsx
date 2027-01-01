/** Only the public product location belongs on a card. A shop address is not an origin. */
export function ProductCardOrigin({ value, verified = false }: { value?: string; verified?: boolean }) {
  if (!value || value === 'Not yet confirmed') return null;
  return (
    <span className="mt-1 block wrap-anywhere text-sm font-normal leading-snug text-[#465573]">
      <span className="font-medium">{verified ? 'Verified origin' : 'Origin'}</span> · {value}
    </span>
  );
}
