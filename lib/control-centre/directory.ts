// Link to the authoritative editors. Never duplicate a value with a second toggle.
import type { BusinessSettingKey } from '../configuration/types';
// Use the update on each feature as the source for both filtering and links.
export const updateNames: Record<number, string> = {
  1: 'Shop opening',
  2: 'Product prices',
  3: 'Seller registration',
  4: 'Search and gifts',
  5: 'Staff tools',
  6: 'Seller Studio',
  7: 'Brands and sizes',
  8: 'Account and file safety',
  9: 'Customer orders',
  10: 'Ratings and reviews',
  11: 'Cart and delivery',
  12: 'Products and shops',
  13: 'Packing and storage',
};
export function directoryUpdate(value: unknown) {
  return typeof value === 'string' && Object.hasOwn(updateNames, value)
    ? Number(value)
    : undefined;
}
const setting = (key: BusinessSettingKey) =>
  '/admin/business-settings?setting=' + key;
export type DirectoryGroup = {
  area: string;
  updates: number[];
  links: [string, string][];
};
export const directory: DirectoryGroup[] = [
  {
    area: 'Marketplace',
    updates: [1, 3],
    links: [
      ['Registered seller fees and waivers', '/admin/upgrade-fees'],
      ['How makers sell', setting('managed_maker_active_model')],
      ['Maker programme', setting('managed_maker_program_mode')],
      ['Company selling account', setting('managed_maker_company_account')],
    ],
  },
  {
    area: 'Customers',
    updates: [9],
    links: [
      ['Recently viewed items', setting('recently_viewed_policy')],
      ['Customer information requests', '/admin/privacy'],
    ],
  },
  {
    area: 'Sellers',
    updates: [1, 3, 6],
    links: [
      ['Shop approvals', '/admin/sellers'],
      ['Seller pricing help', setting('product_profit_helper_enabled')],
    ],
  },
  {
    area: 'Products & catalogue',
    updates: [2, 4, 7, 12],
    links: [
      ['Categories and gift occasions', '/admin/catalog'],
      [
        'Gift seasons and reports',
        '/admin/catalog?view=occasions#gift-seasons',
      ],
      ['Manage brand names', '/admin/products/brands'],
      ['Materials', setting('product_material_suggestions')],
      ['Photo watermark', setting('product_photo_watermark')],
      ['Price additions', setting('price_addition_policy')],
    ],
  },
  {
    area: 'Shopping & checkout',
    updates: [11],
    links: [
      ['Customer service fee', setting('platform_service_fee_policy')],
      ['Fee waivers', '/admin/fee-waivers'],
    ],
  },
  {
    area: 'Orders & fulfilment',
    updates: [9, 12, 13],
    links: [
      ['See open orders', '/admin/orders'],
      ['Warehouse stock', '/admin/orders/inventory'],
      ['Parcel storage', '/admin/orders/custody'],
      ['Book pickups', '/admin/orders/dispatch'],
      ['Parcel problems', '/admin/shipping'],
    ],
  },
  {
    area: 'Delivery & logistics',
    updates: [11, 13],
    links: [
      ['Send parcels together', '/admin/orders/combined-shipping'],
      ['Couriers and automatic pickup', '/admin/orders/delivery-partners'],
      ['Delivery charges', '/admin/delivery-rates'],
    ],
  },
  {
    area: 'Payments & finance',
    updates: [2, 3, 9, 11],
    links: [
      ['Commission rates', '/admin/commission'],
      [
        'Independent seller commission',
        setting('independent_seller_commission_bps'),
      ],
      [
        'Company share of maker sales',
        setting('managed_sale_linked_platform_retention_bps'),
      ],
      ['Waiting days after delivery', setting('seller_delivery_hold_days')],
      ['Minimum payout', setting('platform_payout_minimum_paisa')],
      ['New seller reserve', setting('new_seller_reserve_bps')],
      ['Payout time zone', setting('payout_timezone')],
      ['Payout day', setting('payout_processing_weekday')],
      ['Payout cut-off', setting('payout_cutoff_local_time')],
      ['Business settings and bank accounts', '/admin/business-settings'],
    ],
  },
  {
    area: 'Returns & refunds',
    updates: [9],
    links: [
      [
        'Reasons for maker adjustments',
        setting('managed_adjustment_reason_codes'),
      ],
      ['Returns and complaints', '/admin/cases'],
      ['Refund decisions', '/admin/payments/refunds'],
    ],
  },
  {
    area: 'Reviews & trust',
    updates: [10, 12],
    links: [['Review ratings and seller replies', '/admin/reviews']],
  },
  {
    area: 'Promotions & rewards',
    updates: [4, 9, 10, 11],
    links: [
      ['Loyalty rewards', '/admin/loyalty'],
      ['Coupon codes', '/admin/promo-codes'],
      ['Gift cards', '/admin/gift-cards'],
      ['Referrals', '/admin/referrals'],
    ],
  },
  {
    area: 'Communication',
    updates: [5, 9, 13],
    links: [
      ['Email delivery', '/admin/business-emails'],
      ['Order emails', '/admin/order-emails'],
    ],
  },
  {
    area: 'AI & assistance',
    updates: [6, 7],
    links: [
      ['AI listing help', setting('seller_listing_ai_enabled')],
      ['Daily limit per shop', setting('seller_listing_ai_daily_shop_limit')],
      ['Daily limit for all shops', setting('seller_listing_ai_daily_limit')],
      ['Help replies', setting('support_ai_replies_enabled')],
    ],
  },
  {
    area: 'Website & content',
    updates: [4, 7, 10, 12],
    links: [
      ['Homepage', '/admin/homepage'],
      ['Form editor', '/admin/forms'],
      ['Social links', setting('official_social_links')],
    ],
  },
  {
    area: 'Security & privacy',
    updates: [8],
    links: [
      ['Protect older documents', '/admin/proof-maintenance'],
      ['My account security', '/security'],
      ['Analytics and retention', setting('first_party_analytics_policy')],
    ],
  },
  {
    area: 'Staff & permissions',
    updates: [5, 8],
    links: [
      ['Team access', '/admin/team'],
      ['Policies and staff procedures', '/admin/legal-policies'],
    ],
  },
  {
    area: 'System & maintenance',
    updates: [5, 8, 13],
    links: [
      [
        'Service checks for documents, fees, points, equipment, payments and email',
        '/admin/control-centre?view=setup#service-checks',
      ],
      ['Maintenance and sign-in', '/admin/runtime-controls'],
      ['Store visits and shopping activity', '/admin/analytics'],
      ['Alerts and incidents', '/admin/system-health/incidents'],
      ['Health and backups', '/admin/system-health'],
      ['Activity history', '/admin/activity'],
    ],
  },
];
