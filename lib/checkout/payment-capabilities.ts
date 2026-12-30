import {bankQrAvailable} from '../payments/staging-bank-transfer-qr';
import {getCheckoutCart} from '../cart/selection';
import {getVerifiedCompanyReceivingAccount} from '../payments/company-accounts';
import {fonepayStorageReady, type FonepayTarget} from '../payments/fonepay-checkout-orders';
import {deliveryTestCart} from './delivery-test';
import type {NcmRateCheckout} from '../delivery/ncm-checkout';

export interface CheckoutPaymentCapabilities{
 readonly cod:boolean;
 readonly manual_bank:boolean;
 readonly bankQr?:boolean;
 readonly fonepay?:boolean;
 readonly fonepayLimit?:number;
 readonly fonepayPilot?:boolean;
 readonly fonepayStaging?:boolean;
 readonly deliveryTest?:boolean;
 readonly state:'ready'|'empty'|'cart_unavailable'|'unknown';
}
const unavailable=(state:CheckoutPaymentCapabilities['state']):CheckoutPaymentCapabilities=>({cod:false,manual_bank:false,state});

/** Storage only. Checkout still needs a courier that can collect cash. */
export async function checkoutCodReady(db:D1Database){
 try{
  await db.prepare('SELECT f.order_id,p.collected_paisa,a.receipt_id FROM first_cod_reviews f LEFT JOIN shipping_parcels p ON 1=0 LEFT JOIN cod_company_receipt_allocations a ON 1=0 WHERE 1=0').all();
  return true;
 }catch{return false;}
}

/** Installed bank lifecycle and approved receiving account. Checkout and
 * order-change previews must offer the same bank transfer option. */
export async function checkoutBankAccount(db:D1Database,now=Date.now()){
 try{
  await db.prepare('SELECT i.account_version_id,w.strict_cutoff_at,c.order_id,a.receipt_use_id FROM company_payment_instructions i LEFT JOIN manual_payment_cutoffs w ON 1=0 LEFT JOIN manual_payment_claims c ON 1=0 LEFT JOIN manual_payment_allocations a ON 1=0 WHERE 1=0').all();
  return await getVerifiedCompanyReceivingAccount(db,now);
 }catch{return null;}
}

/** Actual current public cart eligibility; this never activates a seller or approves money.
 * Native checkout still rechecks contacts, prices, stock, holds, terms and bank source atomically.
 * An unavailable new-order method does not invalidate an already committed exact request replay.
 */
export async function readCheckoutPaymentCapabilities(db:D1Database,input:{cartHash:string|null;selection?:string;split?:string;now?:number;customerId?:string;fonepay?:FonepayTarget|null;ncm?:NcmRateCheckout;bankMedia?:{APP_ORIGIN?:string;MEDIA?:Pick<R2Bucket,'get'>}}):Promise<CheckoutPaymentCapabilities>{
 if(!input.cartHash)return unavailable('empty');
 let cart;try{cart=await getCheckoutCart(db,input.cartHash,input.customerId,input.selection,input.split);}catch{return unavailable('unknown');}
 if(!cart.items.length)return unavailable('empty');
 if(cart.hasUnavailableItems)return unavailable('cart_unavailable');
 const test = deliveryTestCart(cart.items,input.customerId,input.fonepay);
 if (test !== 'ordinary') {
  if (test === 'reserved' || !await fonepayStorageReady(db))
   return {...unavailable('cart_unavailable'),deliveryTest:true};
  return {cod:false,manual_bank:false,fonepay:true,fonepayPilot:true,deliveryTest:true,
    fonepayLimit:input.fonepay!.maxAmountPaisa,state:'ready'};
 }
 const eligibleForFonepay = input.customerId && input.fonepay && !input.fonepay.paused && input.fonepay.buyerId === input.customerId && (input.fonepay.publicCheckout || cart.items.length === 1 &&
  cart.items[0].productId === input.fonepay.productId && cart.items[0].quantity === 1);
 const [codSchema,account,fonepay,courierAcceptsCash]=await Promise.all([
  checkoutCodReady(db),
  checkoutBankAccount(db,input.now),
  eligibleForFonepay ? fonepayStorageReady(db) : false,
  input.ncm ? input.ncm.canCollectCod(db) : true,
 ]);
 const cod = codSchema && courierAcceptsCash;
 const manual_bank=Boolean(account);
 let bankQr=false;
 if(account && input.bankMedia)try{
   bankQr=await bankQrAvailable(input.bankMedia.APP_ORIGIN,input.bankMedia.MEDIA,account.accountVersionId);
 }catch{ /* Missing images still allow a transfer. */ }
 return{cod,manual_bank,...(bankQr ? {bankQr:true} : {}),...(fonepay ? {fonepay,fonepayLimit:input.fonepay!.maxAmountPaisa,fonepayPilot:!input.fonepay!.publicCheckout,
  ...(input.fonepay!.stagingUntil ? {fonepayStaging:true} : {})} : {}),state:cod||manual_bank||fonepay?'ready':'unknown'};
}
