import { formatPaisaExact } from '@/lib/marketplace/money-display';
import { productSavings } from '@/lib/products/discount';

const money = (value: number) => formatPaisaExact(value).replace(/\.00$/, '');

/** Use the public offer's buyer price and its matching, approved original. */
export function StorefrontPrice({
  pricePaisa,
  originalPaisa,
  from,
  variant = 'card',
}: {
  pricePaisa: number;
  originalPaisa?: number | null;
  from?: boolean;
  variant?: 'card' | 'phone' | 'detail';
}) {
  const savings = from ? null : productSavings(pricePaisa, originalPaisa);
  const priceClass = {
    detail: 'text-3xl font-bold tracking-tight text-[#14213d] sm:text-4xl',
    phone: 'text-xl font-bold',
    card: 'font-semibold',
  }[variant];
  const offerClass = { detail: 'text-lg', phone: 'text-base', card: 'text-sm' }[
    variant
  ];
  return (
    <span className="block min-w-0 wrap-anywhere">
      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span
          className={priceClass}
          data-public-offer-price={variant === 'detail' || undefined}
        >
          {from ? 'From ' : ''}
          {money(pricePaisa)}
        </span>
        {savings && originalPaisa != null && (
          <span
            className={`inline-flex flex-wrap items-baseline gap-x-2 gap-y-1 ${offerClass}`}
          >
            <del
              className="font-normal text-muted-foreground"
              aria-label={`Original price ${money(originalPaisa)}`}
            >
              {money(originalPaisa)}
            </del>
            <span className="font-semibold text-[#a8232e]">
              {savings.label.toUpperCase()}
            </span>
          </span>
        )}
      </span>
      {savings && (
        <span
          className={`mt-1 block font-normal text-[#1f664b] ${variant === 'card' ? 'text-sm' : 'text-base'}`}
        >
          You save {money(savings.savedPaisa)}.
        </span>
      )}
    </span>
  );
}
