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
  13: 'Control Centre and packing',
  14: 'Website performance, seller banking and account menus',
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
  links: [
    label: string,
    href: string,
    keywords: string,
    updates: number[],
    kind?: 'work',
  ][];
};
export const directory: DirectoryGroup[] = [
  {
    area: 'Marketplace',
    updates: [1, 3],
    links: [
      [
        'Registered seller fees and waivers',
        '/admin/upgrade-fees',
        'दर्ता शुल्क छुट registration',
        [3],
      ],
      [
        'How makers sell',
        setting('managed_maker_active_model'),
        'निर्माताले बेच्ने तरिका',
        [1, 3],
      ],
      [
        'Maker programme',
        setting('managed_maker_program_mode'),
        'निर्माता कार्यक्रम',
        [1, 3],
      ],
      [
        'Company selling account',
        setting('managed_maker_company_account'),
        'कम्पनीको बिक्री खाता',
        [1, 3],
      ],
    ],
  },
  {
    area: 'Customers',
    updates: [9, 14],
    links: [
      [
        'Recently viewed items',
        setting('recently_viewed_policy'),
        'भर्खर हेरेका सामान',
        [9],
      ],
      [
        'Customer information requests',
        '/admin/privacy',
        'ग्राहकको जानकारी अनुरोध privacy',
        [9],
        'work',
      ],
    ],
  },
  {
    area: 'Sellers',
    updates: [1, 2, 3, 6, 14],
    links: [
      [
        'Shop approvals',
        '/admin/sellers',
        'पसल स्वीकृति approval',
        [1, 3],
        'work',
      ],
      [
        'Seller pricing help',
        setting('product_profit_helper_enabled'),
        'मूल्य सहयोग profit',
        [2, 6],
      ],
    ],
  },
  {
    area: 'Products & catalogue',
    updates: [2, 4, 7, 12],
    links: [
      [
        'Categories and gift occasions',
        '/admin/catalog',
        'वर्ग उपहार अवसर category',
        [4, 7, 12],
      ],
      [
        'Gift seasons and reports',
        '/admin/catalog?view=occasions#gift-seasons',
        'उपहार मौसम चाडपर्व',
        [4],
      ],
      [
        'Manage brand names',
        '/admin/products/brands',
        'ब्रान्ड नाम brand',
        [4, 7, 12],
      ],
      [
        'Materials',
        setting('product_material_suggestions'),
        'सामग्री materials',
        [4, 7],
      ],
      [
        'Photo watermark',
        setting('product_photo_watermark'),
        'फोटो चिन्ह',
        [7, 12],
      ],
      [
        'Price additions',
        setting('price_addition_policy'),
        'मूल्य थप रकम price',
        [2],
      ],
    ],
  },
  {
    area: 'Shopping & checkout',
    updates: [11],
    links: [
      [
        'Customer service fee',
        setting('platform_service_fee_policy'),
        'ग्राहक सेवा शुल्क',
        [11],
      ],
      ['Fee waivers', '/admin/fee-waivers', 'शुल्क छुट', [11]],
    ],
  },
  {
    area: 'Orders & fulfilment',
    updates: [9, 12, 13],
    links: [
      ['See open orders', '/admin/orders', 'खुला अर्डर', [9, 12, 13], 'work'],
      [
        'Warehouse stock',
        '/admin/orders/inventory',
        'गोदाम मौज्दात bins inventory',
        [13],
        'work',
      ],
      [
        'Parcel storage',
        '/admin/orders/custody',
        'पार्सल भण्डारण',
        [13],
        'work',
      ],
      [
        'Book pickups',
        '/admin/orders/dispatch',
        'सामान उठाउने पिकअप',
        [13],
        'work',
      ],
      ['Parcel problems', '/admin/shipping', 'पार्सल समस्या', [9, 13], 'work'],
    ],
  },
  {
    area: 'Delivery & logistics',
    updates: [11, 13],
    links: [
      [
        'Send parcels together',
        '/admin/orders/combined-shipping',
        'पार्सल सँगै पठाउने combined shipping',
        [11, 13],
        'work',
      ],
      [
        'Couriers and automatic pickup',
        '/admin/orders/delivery-partners',
        'कुरियर स्वतः पिकअप',
        [11, 13],
      ],
      [
        'Delivery charges',
        '/admin/delivery-rates',
        'ढुवानी शुल्क अतिरिक्त पसल प्रतिशत additional extra second shop percent delivery rate',
        [11],
      ],
    ],
  },
  {
    area: 'Payments & finance',
    updates: [2, 3, 9, 11],
    links: [
      ['Commission rates', '/admin/commission', 'कमिसन दर', [2, 3, 11]],
      [
        'Independent seller commission',
        setting('independent_seller_commission_bps'),
        'स्वतन्त्र विक्रेता कमिसन',
        [2, 3],
      ],
      [
        'Company share of maker sales',
        setting('managed_sale_linked_platform_retention_bps'),
        'निर्माता बिक्री कम्पनी हिस्सा',
        [2, 3],
      ],
      [
        'Waiting days after delivery',
        setting('seller_delivery_hold_days'),
        'वितरणपछि पर्खने दिन',
        [9, 11],
      ],
      [
        'Minimum payout',
        setting('platform_payout_minimum_paisa'),
        'न्यूनतम भुक्तानी',
        [3, 9],
      ],
      [
        'New seller reserve',
        setting('new_seller_reserve_bps'),
        'नयाँ विक्रेता जगेडा',
        [3],
      ],
      [
        'Payout time zone',
        setting('payout_timezone'),
        'भुक्तानी समय क्षेत्र',
        [3, 9],
      ],
      [
        'Payout day',
        setting('payout_processing_weekday'),
        'भुक्तानी दिन',
        [3, 9],
      ],
      [
        'Payout cut-off',
        setting('payout_cutoff_local_time'),
        'भुक्तानी अन्तिम समय',
        [3, 9],
      ],
      [
        'Business settings and bank accounts',
        '/admin/business-settings',
        'व्यवसाय बैंक खाता bank details evidence',
        [2, 3, 9, 11],
      ],
    ],
  },
  {
    area: 'Returns & refunds',
    updates: [9, 12],
    links: [
      [
        'Reasons for maker adjustments',
        setting('managed_adjustment_reason_codes'),
        'निर्माता समायोजन कारण',
        [9],
      ],
      [
        'Returns and complaints',
        '/admin/cases',
        'फिर्ता गुनासो report shop',
        [9, 12],
        'work',
      ],
      [
        'Refund decisions',
        '/admin/payments/refunds',
        'पैसा फिर्ता',
        [9],
        'work',
      ],
    ],
  },
  {
    area: 'Reviews & trust',
    updates: [10, 12],
    links: [
      [
        'Review ratings and seller replies',
        '/admin/reviews',
        'मूल्याङ्कन समीक्षा विक्रेता जवाफ',
        [10, 12],
        'work',
      ],
    ],
  },
  {
    area: 'Promotions & rewards',
    updates: [4, 9, 10, 11],
    links: [
      [
        'Loyalty rewards',
        '/admin/loyalty',
        'अङ्क पुरस्कार points',
        [9, 10, 11],
      ],
      ['Coupon codes', '/admin/promo-codes', 'कुपन कोड', [4, 11]],
      ['Gift cards', '/admin/gift-cards', 'उपहार कार्ड', [4, 11]],
      ['Referrals', '/admin/referrals', 'साथी निमन्त्रणा', [9, 11]],
    ],
  },
  {
    area: 'Communication',
    updates: [5, 9, 13],
    links: [
      ['Email delivery', '/admin/business-emails', 'इमेल पठाउने', [5, 9, 13]],
      ['Order emails', '/admin/order-emails', 'अर्डर इमेल', [9, 13]],
    ],
  },
  {
    area: 'AI & assistance',
    updates: [6, 7],
    links: [
      [
        'AI listing help',
        setting('seller_listing_ai_enabled'),
        'सामान राख्न सहयोग कृत्रिम बुद्धिमत्ता',
        [6, 7],
      ],
      [
        'Daily limit per shop',
        setting('seller_listing_ai_daily_shop_limit'),
        'प्रति पसल दैनिक सीमा listing AI',
        [6, 7],
      ],
      [
        'Daily limit for all shops',
        setting('seller_listing_ai_daily_limit'),
        'सबै पसलको दैनिक सीमा listing AI',
        [6, 7],
      ],
      [
        'Help replies',
        setting('support_ai_replies_enabled'),
        'सहयोग जवाफ support',
        [6, 7],
      ],
    ],
  },
  {
    area: 'Website & content',
    updates: [4, 7, 10, 12],
    links: [
      ['Homepage', '/admin/homepage', 'गृहपृष्ठ', [4, 12]],
      [
        'Form editor',
        '/admin/forms',
        'फारम सम्पादन wording labels',
        [4, 7, 10, 12],
      ],
      [
        'Social links',
        setting('official_social_links'),
        'सामाजिक सञ्जाल',
        [12],
      ],
    ],
  },
  {
    area: 'Security & privacy',
    updates: [8],
    links: [
      [
        'Protect older documents',
        '/admin/proof-maintenance',
        'पुराना कागजात सुरक्षा',
        [8],
        'work',
      ],
      [
        'My account security',
        '/security',
        'मेरो खाता सुरक्षा two step verification password MFA',
        [8],
      ],
      [
        'Analytics and retention',
        setting('first_party_analytics_policy'),
        'विश्लेषण जानकारी राख्ने अवधि',
        [8],
      ],
    ],
  },
  {
    area: 'Staff & permissions',
    updates: [5, 8],
    links: [
      [
        'Team access',
        '/admin/team',
        'कर्मचारी पहुँच अनुमति permissions',
        [5, 8],
      ],
      [
        'Policies and staff procedures',
        '/admin/legal-policies',
        'नीति कर्मचारी प्रक्रिया',
        [5, 8],
      ],
    ],
  },
  {
    area: 'System & maintenance',
    updates: [5, 8, 13, 14],
    links: [
      [
        'Service checks for documents, fees, points, equipment, payments and email',
        '/admin/control-centre?view=setup#service-checks',
        'सेवा जाँच कागजात शुल्क अङ्क उपकरण भुक्तानी इमेल readiness setup',
        [5, 8, 13],
      ],
      [
        'Maintenance and sign-in',
        '/admin/runtime-controls',
        'मर्मत साइन इन login',
        [5, 8, 13],
      ],
      [
        'Store visits and shopping activity',
        '/admin/analytics',
        'पसल भ्रमण गतिविधि analytics',
        [5, 13],
        'work',
      ],
      [
        'Alerts and incidents',
        '/admin/system-health/incidents',
        'सूचना घटना',
        [5, 8, 13],
        'work',
      ],
      [
        'Health and backups',
        '/admin/system-health',
        'स्वास्थ्य ब्याकअप recovery restore transfer',
        [5, 8, 13, 14],
        'work',
      ],
      [
        'Activity history',
        '/admin/activity',
        'गतिविधि इतिहास audit',
        [5, 8, 13],
        'work',
      ],
    ],
  },
];
