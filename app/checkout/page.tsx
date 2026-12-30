import { purchaseWindows } from '@/lib/returns/purchase-windows';
import { showControl } from '@/lib/control-centre/access';
import {getDeliveryRates} from '@/lib/db/repositories/delivery-rates';
import {readCheckoutPaymentCapabilities} from '@/lib/checkout/payment-capabilities';
import {CART_COOKIE,hashOpaqueToken} from '@/lib/cart/session';
import { buyNowCartHash, isBuyNowReference, parseCartSelection, parseSplit } from '@/lib/cart/checkout-scope';
import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getWallet } from '@/lib/db/repositories/wallet';

import { CheckoutForm } from '@/components/commerce/checkout-form';
import { CheckoutHeader } from '@/components/commerce/checkout-header';
import { SiteFooter } from '@/components/layout/site-footer';
import { getShoppingPageCustomer } from '@/lib/cart/shopping-page-customer';
import { env } from 'cloudflare:workers';
import { requireDatabase } from '@/lib/db/d1';
import { resolveSplitAddress } from '@/lib/cart/split-checkout';
import { listCustomerAddresses } from '@/lib/db/repositories/customers';
import {getContactVerificationStatus, resolveCheckoutContactPolicy} from '@/lib/auth/contact-verification';
import { getCheckoutPolicyContext } from '@/lib/checkout/policy-context';
import { getPlatformServiceFee } from '@/lib/db/repositories/platform-service-fee';
import { VARIANT_PRICING_RULE_VERSION, variantPricingMode } from '@/lib/products/variant-pricing';
import { ncmRateCheckout } from '@/lib/delivery/ncm-checkout';
import { ncmDemoCheckout } from '@/lib/shipping/ncm-demo-checkout';
import { customerMustConfirmCod } from '@/lib/orders/first-cod-review';
import { checkoutFonepay } from '@/lib/payments/fonepay-service';

export const metadata: Metadata = { title: 'Secure checkout' };
export const dynamic = 'force-dynamic';

export default async function CheckoutPage({ searchParams }: {
  searchParams?: Promise<{ buyNow?: string | string[]; items?: string | string[]; split?: string | string[] }>;
} = {}) {
  const { buyNow, items, split: destination } = (await searchParams) ?? {};
  const selection = parseCartSelection(items, buyNow);
  const split = parseSplit(destination, selection);
  const cookieStore = await cookies();
  const cartToken = cookieStore.get(CART_COOKIE)?.value;
  if (split === null || selection === null || (selection && !cartToken)) {
    return <><CheckoutHeader /><main id="main-content" className="mx-auto max-w-xl p-6">
      <h1 className="text-2xl font-semibold">Choose your items again</h1>
      <p className="mt-2">We couldn’t match this choice to your cart. No order was placed.</p>
      <Link href="/cart" className="inline-flex min-h-11 items-center underline">Back to cart</Link>
    </main></>;
  }
  if (buyNow !== undefined && (!isBuyNowReference(buyNow) || !cartToken)) {
    return <><CheckoutHeader /><main id="main-content" className="mx-auto max-w-xl p-6">
      <h1 className="text-2xl font-semibold">We can’t find this choice</h1>
      <p className="mt-2">Open the product and choose Buy now again. Your cart stays as it is.</p>
      <Link href="/shop" className="inline-flex min-h-11 items-center underline">Back to the shop</Link>
    </main></>;
  }
  const regularHash = cartToken ? await hashOpaqueToken(cartToken) : null;
  const cartHash = buyNow && regularHash ? await buyNowCartHash(regularHash, buyNow) : regularHash;
  const database=requireDatabase(env as unknown as {DB?:D1Database});
  const [deliveryRates, customer] = await Promise.all([getDeliveryRates(database), getShoppingPageCustomer()]);
  const ncm = ncmRateCheckout(env);
  const { replacementWindows, ...paymentCapabilities } = await readCheckoutPaymentCapabilities(database,{
    cartHash,selection,split,customerId:customer?.userId,fonepay:checkoutFonepay(database,customer?.userId),ncm,
    includeReplacementTerms: true,
    bankMedia:env as unknown as {APP_ORIGIN?:string;MEDIA?:R2Bucket},
  });
  const windows = replacementWindows === undefined
    ? await purchaseWindows(database).then(result => result.windows).catch(() => null)
    : replacementWindows;
  const contactStatus=customer?await getContactVerificationStatus(database,customer):null;
  const contactPolicy=resolveCheckoutContactPolicy((env as unknown as {CHECKOUT_CONTACT_POLICY?:string}).CHECKOUT_CONTACT_POLICY);
  const wallet = customer
    ? await getWallet(database, customer.userId)
    : null;
  const referralCode =
    (await cookies()).get('hastabazaar_referral')?.value || '';
  const addresses = customer
    ? await listCustomerAddresses(database, customer.userId)
    : [];
  const address = split && selection && customer
    ? await resolveSplitAddress(customer.userId, addresses, selection, split) : undefined;
  if (split && !address) return <><CheckoutHeader /><main id="main-content" className="mx-auto max-w-xl p-6">
    <h1 className="text-2xl font-semibold">Check the delivery address</h1>
    <p className="mt-2">We couldn’t match this saved address to your account. Check your orders before you choose again.</p>
    <Link href="/account/orders" className="mr-5 inline-flex min-h-11 items-center underline">My orders</Link>
    <Link href="/cart" className="inline-flex min-h-11 items-center underline">Back to cart</Link>
  </main></>;
  return (
    <div className="min-h-dvh bg-[#f5efe3] text-[#14213d]">
      <CheckoutHeader />
      <main tabIndex={-1} id="main-content" className="work-screen mx-auto w-full max-w-[1264px] px-4 pb-16 pt-6 md:px-12 md:pb-20 md:pt-9 min-[1360px]:px-0">
        <h1 className="font-heading text-4xl leading-none tracking-tight sm:text-5xl">Checkout</h1>
        <div className="mt-6">
          <CheckoutForm
            ordersOpen={await showControl(database,'orders')}
            cartScope={cartHash??'no-cart'}
            buyNow={buyNow}
            selection={selection} split={split}
            paymentCapabilities={paymentCapabilities}
            pricingRuleVersion={await variantPricingMode(database) ? VARIANT_PRICING_RULE_VERSION : undefined}
            serviceFee={await getPlatformServiceFee(database)}
            returnWindows={windows ?? undefined}
            policyContext={windows ? await getCheckoutPolicyContext(windows) : undefined}
            deliveryRates={deliveryRates}
            ncmQuotesEnabled={Boolean(ncm || (paymentCapabilities.deliveryTest && paymentCapabilities.fonepay && ncmRateCheckout(env,true)))}
            ncmDemoQuotesEnabled={Boolean(ncmDemoCheckout(env))}
            walletBalancePaisa={wallet?.balancePaisa ?? 0}
            referralCampaign={wallet?.campaign}
            initialReferralCode={referralCode}
            customerEmail={customer?.email}
            customerPhone={customer?.phone ?? undefined}
            contactStatus={contactStatus}
            contactPolicy={contactPolicy}
            customerId={customer?.userId}
            customerDisplayName={customer?.displayName}
            codConfirmationRequired={customer ? await customerMustConfirmCod(database, customer.userId) : false}
            savedAddresses={address ? [address] : addresses}
          />
        </div>
      </main>
      <SiteFooter compact />
    </div>
  );
}
