import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { payableOrderTotalSql } from '../db/repositories/platform-service-fee';
import { issuedBankAccountSql } from '../payments/issued-bank-account';
import { readCustomerDelayQuestions, type CustomerDelayQuestion } from './customer-delay-answer';
import { displayStatus, readCustomerOrderParcels, type CustomerOrderParcel } from './customer-parcels';

type OrderRow = {
  id: string;
  orderNumber: string;
  placedAt: number;
  status: string;
  paymentMode: string;
  paymentStatus: string;
  fonepay: number;
  grandTotalPaisa: number;
  firstCodPending: number;
  hasAftercare: number;
  paymentDeadline: number | null;
  paymentCutoff: number | null;
  paymentClosed: number | null;
  paymentVerified: number | null;
  paymentReleased: number | null;
  claimStatus: string | null;
  remainingPaisa: number | null;
  paymentException: number;
  accountReview?: number;
  now: number;
};

export type CustomerOrderSummary = Omit<OrderRow, 'firstCodPending' | 'hasAftercare' | 'fonepay' | 'now'> & {
  firstCodPending: boolean;
  hasAftercare: boolean;
  bankAction: boolean;
  bankReview: boolean;
  fonepay: boolean;
  parcels: CustomerOrderParcel[];
  questions: CustomerDelayQuestion[];
};

type PaymentState = Pick<OrderRow, 'status' | 'paymentMode' | 'paymentDeadline' | 'paymentCutoff' | 'paymentClosed' |
  'paymentVerified' | 'paymentReleased' | 'claimStatus' | 'remainingPaisa' | 'paymentException' | 'accountReview' | 'now'>;

export function customerOrderPaymentAction(payment: PaymentState) {
  if (payment.paymentMode !== 'prepaid' || payment.status !== 'placed') return { bankAction: false, bankReview: false };
  if (payment.paymentException) return { bankAction: false, bankReview: true };
  if (payment.paymentVerified !== null) return { bankAction: false, bankReview: payment.paymentReleased === null };
  const open = payment.paymentClosed === null && (payment.paymentCutoff ?? 0) > payment.now;
  const underReview = ['submitted', 'clarified'].includes(payment.claimStatus ?? '') ||
    (Boolean(payment.accountReview) && payment.claimStatus !== 'needs_information');
  const transferDue = (payment.remainingPaisa ?? 0) > 0 && (payment.paymentDeadline ?? 0) > payment.now;
  return { bankAction: open && (payment.claimStatus === 'needs_information' || !underReview && transferDue), bankReview: open && underReview };
}

type Viewer = { id: string; authSubject: string };
const owner = `o.customer_id=? AND HEX(o.customer_id)=HEX(?) AND HEX(u.auth_subject)=HEX(?) AND u.status='active'
  AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role='customer')`;

async function readHeaders(db: D1Database, viewer: Viewer, limit?: number) {
  const [rows, questions] = await Promise.all([
    db.prepare(`SELECT o.id,o.order_number AS orderNumber,COALESCE(o.placed_at,o.created_at) AS placedAt,o.status,
      o.payment_mode AS paymentMode,o.payment_status AS paymentStatus,${payableOrderTotalSql('o')} AS grandTotalPaisa,
      EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.provider='fonepay') AS fonepay,
      CASE WHEN f.status='pending' AND o.status<>'cancelled' THEN 1 ELSE 0 END AS firstCodPending,
      CASE WHEN EXISTS(SELECT 1 FROM return_requests r JOIN order_items i ON i.id=r.order_item_id WHERE i.order_id=o.id)
        OR EXISTS(SELECT 1 FROM complaints c WHERE c.order_id=o.id) THEN 1 ELSE 0 END AS hasAftercare,
      w.deadline_at AS paymentDeadline,w.cutoff_at AS paymentCutoff,w.closed_at AS paymentClosed,w.paid_at AS paymentVerified,
      w.released_at AS paymentReleased,c.current_state AS claimStatus,${checkoutCommitClock(db)} AS now,
      CASE WHEN w.order_id IS NOT NULL AND NOT ${issuedBankAccountSql('w.order_id')} THEN 1 ELSE 0 END AS accountReview,
      CASE WHEN b.payable_paisa>b.received_paisa THEN b.payable_paisa-b.received_paisa ELSE NULL END AS remainingPaisa,
      CASE WHEN EXISTS(SELECT 1 FROM manual_payment_exceptions x WHERE x.order_id=o.id
        AND x.kind IN('receipt_reversal','cancelled_money','expired_money') AND x.state<>'resolved') THEN 1 ELSE 0 END AS paymentException
      FROM orders o JOIN users u ON u.id=o.customer_id LEFT JOIN first_cod_reviews f ON f.order_id=o.id
      LEFT JOIN manual_payment_cutoffs w ON w.order_id=o.id LEFT JOIN manual_payment_claims c ON c.order_id=o.id
      LEFT JOIN manual_payment_balances b ON b.order_id=o.id
      WHERE ${owner} ORDER BY o.created_at DESC,o.id DESC ${limit !== undefined ? 'LIMIT ?' : ''}`)
      .bind(viewer.id, viewer.id, viewer.authSubject, ...(limit !== undefined ? [limit] : [])).all<OrderRow>(),
    readCustomerDelayQuestions(db, viewer),
  ]);
  const byOrder = new Map<string, CustomerDelayQuestion[]>();
  for (const question of questions) {
    const orderQuestions = byOrder.get(question.orderId) ?? [];
    orderQuestions.push(question);
    byOrder.set(question.orderId, orderQuestions);
  }
  const headers = rows.results.map(({ now, ...row }) => {
    return { ...row, firstCodPending: Boolean(row.firstCodPending), hasAftercare: Boolean(row.hasAftercare), fonepay: Boolean(row.fonepay),
      ...customerOrderPaymentAction({ ...row, now }),
      questions: byOrder.get(row.id) ?? [] };
  });
  return { headers, questions };
}

type OrderHeader = Awaited<ReturnType<typeof readHeaders>>['headers'][number];
async function attachParcels(db: D1Database, headers: OrderHeader[]): Promise<CustomerOrderSummary[]> {
  const parcels = await readCustomerOrderParcels(db, headers.map(row => row.id), {withNcmProgress:true});
  return headers.map(row => ({ ...row, parcels: parcels.get(row.id) ?? [] }));
}

export async function readCustomerOrderList(db: D1Database, viewer: Viewer, limit = 100) {
  const {headers} = await readHeaders(db, viewer, limit);
  return attachParcels(db, headers);
}

export const customerOrderTabs = [
  ['active', 'Active'], ['delivered', 'Delivered'], ['help', 'Returns & help'], ['cancelled', 'Cancelled'],
] as const;
const extraTabs = [['payments', 'Payment checks'], ['parcels', 'Multiple shops']] as const;
export function visibleOrderTabs(extra:boolean) {
  return extra ? [...customerOrderTabs,...extraTabs] : customerOrderTabs;
}
export type CustomerOrderTab = ReturnType<typeof visibleOrderTabs>[number][0];

export function currentOrderTab(requested:unknown, extra:boolean):CustomerOrderTab {
  return visibleOrderTabs(extra).find(([key])=>key===requested)?.[0] ?? 'active';
}

function tabMatches(order: OrderHeader & {parcels: Pick<CustomerOrderParcel, 'sellerId' | 'status'>[]}, tab: CustomerOrderTab) {
  if (tab === 'payments') return order.status !== 'cancelled' && (order.bankAction || order.bankReview ||
    order.fonepay && (order.status === 'pending_payment' || order.status === 'placed'));
  if (tab === 'parcels') return new Set(order.parcels.map(parcel => parcel.sellerId)).size > 1;
  if (tab === 'help') return order.hasAftercare;
  if (tab === 'cancelled') return order.status === 'cancelled';
  if (tab === 'delivered') return order.status === 'delivered' || order.parcels.some(parcel => parcel.status === 'delivered');
  return order.status !== 'cancelled' && (order.parcels.length
    ? order.parcels.some(parcel => !['delivered', 'cancelled', 'returned'].includes(parcel.status))
    : (order.fonepay && order.status === 'pending_payment') || ['placed', 'confirmed', 'packing', 'ready_for_pickup', 'dispatched'].includes(order.status));
}

export function selectCustomerOrders(orders: readonly CustomerOrderSummary[], tab: CustomerOrderTab, query: string) {
  const needle = query.trim().toLocaleLowerCase('en-NP');
  return orders.filter(order => tabMatches(order, tab) && (!needle || order.orderNumber.toLocaleLowerCase('en-NP').includes(needle) ||
    order.parcels.some(parcel => [parcel.sellerName, ...parcel.items.map(item => item.name)]
      .some(value => value.toLocaleLowerCase('en-NP').includes(needle)))));
}

// Filter before slicing. Fetch media, courier details and cash allocations
// only for the visible page. Keep urgent tasks independent of search and page.
export const ordersPerPage = 20;
export type CustomerOrderPage = Awaited<ReturnType<typeof readCustomerOrderPage>>;
export async function readCustomerOrderPage(db: D1Database, viewer: Viewer, tab: CustomerOrderTab, query: string, page?: unknown) {
  const needle = query.trim().toLocaleLowerCase('en-NP');
  const [{headers, questions}, rows] = await Promise.all([
    readHeaders(db, viewer),
    db.prepare(`SELECT i.order_id AS orderId, i.seller_id AS sellerId, i.fulfillment_status AS status,
        j.status AS shipping, ${needle ? 'i.seller_name_snapshot' : 'NULL'} AS shop,
        ${needle ? 'i.product_name_snapshot' : 'NULL'} AS item
      FROM orders o JOIN users u ON u.id=o.customer_id JOIN order_items i ON i.order_id=o.id
      LEFT JOIN shipping_jobs j ON j.order_id=o.id AND j.seller_id=i.seller_id AND j.direction='outbound'
        AND EXISTS(SELECT 1 FROM shipping_parcels p WHERE p.shipping_job_id=j.id)
      WHERE ${owner} ORDER BY i.order_id,i.seller_id,i.created_at,i.id`)
      .bind(viewer.id, viewer.id, viewer.authSubject)
      .all<{orderId: string; sellerId: string; status: string; shipping: string | null; shop: string | null; item: string | null}>(),
  ]);
  const index = new Map<string, Map<string, typeof rows.results>>();
  for (const row of rows.results) {
    const sellers = index.get(row.orderId) ?? new Map<string, typeof rows.results>();
    const items = sellers.get(row.sellerId) ?? [];
    items.push(row);
    sellers.set(row.sellerId, items);
    index.set(row.orderId, sellers);
  }
  const counts = new Map<CustomerOrderTab, number>();
  const matches = (text?: string | null) => text?.toLocaleLowerCase('en-NP').includes(needle);
  const filtered = headers.filter(header => {
    const sellers = [...(index.get(header.id) ?? [])];
    if (needle && !matches(header.orderNumber) &&
      !sellers.some(([,items]) => matches(items[0].shop) || items.some(item => matches(item.item)))) return false;
    const parcels = sellers.map(([sellerId, items]) => ({
      sellerId, status: displayStatus(items, items[0].shipping ? {status: items[0].shipping} : undefined, header),
    }));
    const order = {...header, parcels};
    for (const [key] of visibleOrderTabs(true)) {
      if (tabMatches(order, key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return tabMatches(order, tab);
  });
  const pages = Math.max(1, Math.ceil(filtered.length / ordersPerPage));
  const current = typeof page === 'string' && /^[1-9]\d{0,7}$/.test(page) ? Math.min(Number(page), pages) : 1;
  const orders = await attachParcels(db, filtered.slice((current - 1) * ordersPerPage, current * ordersPerPage));
  return {orders, pages, current, counts, questions, total: headers.length,
    payments: headers.filter(row => row.bankAction), numbers: new Map(headers.map(row => [row.id, row.orderNumber]))};
}
