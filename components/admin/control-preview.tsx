'use client';
import Link from 'next/link';
import { useState } from 'react';
import { taskTime } from '@/lib/admin/task-time';
import {
  currentSetting,
  featureKeys,
  features,
  type Feature,
  type Panel,
} from '@/lib/control-centre/features';
import {
  controlStatus,
  previewRoles as roles,
  type OperationsSetup,
} from '@/lib/control-centre/operational-status';
import { examples } from '@/lib/control-centre/examples';

type Role = (typeof roles)[number];
// Choose the person using the tool. This never changes a session or simulates permissions.
export const audience: Record<Feature, Role[]> = {
  sellerAccountMenu: ['Seller', 'Staff', 'Super Admin'],
  accountDropdown: ['Customer', 'Seller', 'Staff', 'Super Admin'],
  websitePerformance: ['Customer', 'Seller', 'Super Admin'],
  earlyBankDetails: ['Seller', 'Super Admin'],
  bankReminders: ['Seller', 'Super Admin'],
  bankProofRemoval: ['Seller', 'Super Admin'],
  discoveryFilters: ['Customer'],
  recipientIdeas: ['Customer'],
  relatedListings: ['Customer'],
  shopStories: ['Customer'],
  mediaZoom: ['Customer'],
  buyerCollections: ['Customer'],
  shopReports: ['Customer', 'Staff'],
  shopAnalytics: ['Seller'],
  cartLimits: ['Customer'],
  ncmWeights: ['Customer', 'Super Admin'],
  deliverySubsidy: ['Customer', 'Super Admin'],
  preparationCalendar: ['Seller', 'Staff'],
  packingPhotos: ['Seller', 'Staff'],
  assistedPacking: ['Seller', 'Staff'],
  bulkPreparation: ['Seller'],
  warehouseBilling: ['Super Admin', 'Seller'],
  bulkBooking: ['Staff', 'Super Admin'],
  verifyListingFacts: ['Super Admin'],
  conversionAssistance: ['Seller', 'Staff', 'Super Admin'],
  conversionPayments: ['Seller', 'Super Admin'],
  sellerConversion: ['Seller', 'Staff', 'Super Admin'],
  proofMaintenance: ['Super Admin'],
  orderAdjustments: ['Customer', 'Seller'],
  reviewRewards: ['Customer', 'Super Admin'],
  customProduction: ['Customer', 'Seller'],
  combinedShipping: ['Super Admin'],
  warehouseInventory: ['Super Admin'],
  opening: ['Seller', 'Super Admin'],
  prices: ['Seller', 'Staff'],
  makerRequests: ['Seller'],
  upgradeAssistance: ['Seller', 'Staff'],
  gifts: ['Customer'],
  staffShortcuts: ['Staff', 'Super Admin'],
  approvalCentre: ['Super Admin'],
  holidayMode: ['Seller'],
  listingHelp: ['Seller'],
  listingTemplates: ['Seller'],
  draftRemoval: ['Seller'],
  listingGuides: ['Seller'],
  sizeFilters: ['Customer'],
  sizeChartImages: ['Customer', 'Seller'],
  twoStepSetup: [...roles],
  registrationWithdrawal: ['Seller', 'Super Admin'],
  accountProtection: [...roles],
  orderFilters: ['Customer'],
  returnExtensions: ['Customer', 'Seller', 'Staff', 'Super Admin'],
  orderChanges: ['Customer', 'Seller'],
  reviewReminders: ['Customer'],
  reviewTags: ['Customer'],
  reviews: ['Customer'],
  cartSelection: ['Customer'],
  orders: ['Customer'],
  helpChoose: ['Customer'],
  productCompare: ['Customer'],
  shopSearch: ['Customer'],
  invoicePrinting: ['Customer'],
  packingSlips: ['Seller'],
  upgradeReview: ['Seller', 'Super Admin'],
  sizeGuideLibrary: ['Seller'],
  brandManagement: ['Super Admin'],
  brandFilters: ['Customer'],
  deliveryChanges: ['Customer'],
  reviewGallery: ['Customer'],
  reviewHelpful: ['Customer'],
  reviewEdits: ['Customer', 'Staff'],
  reviewService: ['Customer', 'Staff'],
  splitCheckout: ['Customer'],
  warehouseCustody: ['Super Admin'],
  parcelCodes: ['Seller'],
  bulkPacking: ['Seller'],
  parcelHandover: ['Seller'],
  packing: ['Seller'],
  reviewHandovers: ['Staff', 'Super Admin'],
  seasonalGifts: ['Customer', 'Super Admin'],
  discoveryReports: ['Super Admin'],
  productQuestions: ['Customer', 'Seller'],
  publicProductAnswers: ['Customer', 'Seller', 'Staff'],
  productQuotes: ['Customer', 'Seller'],
  shopFollowing: ['Customer'],
  shopAlerts: ['Customer'],
  shopSharing: ['Customer'],
};
const input =
  'block mt-1 font-normal text-base p-2 rounded-lg min-h-11 border bg-white w-full min-w-0';
export function ControlPreview({
  panel,
  now,
  matches,
  proofStatus,
  setup,
}: {
  setup?: OperationsSetup;
  panel: Panel;
  now: number;
  matches: (text: string) => boolean;
  proofStatus?: 'encrypted' | 'blocked' | 'local';
}) {
  const [role, setRole] = useState<Role>('Customer');
  const [shop, setShop] = useState('');
  const [moment, setMoment] = useState(0);
  const dates = [
    ...new Set(
      featureKeys.flatMap((key) => {
        const plan = currentSetting(panel.settings[key], now).planned;
        return plan ? [plan.at] : [];
      }),
    ),
  ].sort((a, b) => a - b);
  const at = dates.includes(moment) ? moment : now;
  const list = featureKeys.filter(
    (key) =>
      audience[key].includes(role) &&
      matches(
        [features[key].name, features[key].area, ...examples[key]].join(' '),
      ),
  );
  return (
    <div className="space-y-4 text-sm leading-6">
      <div className="rounded-xl bg-white border p-4 space-y-3">
        <h2 className="text-base font-bold">Preview feature access</h2>
        <p>
          Check what each role can use. This preview never signs in as anyone or
          places an order. Stock, account access and other checks still apply.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="font-semibold min-w-0">
            Preview as
            <select
              aria-label="Preview as"
              className={input}
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
            >
              {roles.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label className="font-semibold min-w-0">
            Shop
            <select
              aria-label="Preview shop"
              className={input}
              value={shop}
              onChange={(e) => setShop(e.target.value)}
            >
              <option value="">General rules</option>
              {panel.shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.id}
                </option>
              ))}
            </select>
          </label>
          <label className="font-semibold min-w-0">
            Time in Nepal
            <select
              aria-label="Preview time in Nepal"
              className={input}
              value={at === now ? 0 : at}
              onChange={(e) => setMoment(Number(e.target.value))}
            >
              <option value={0}>Now</option>
              {dates.map((date) => (
                <option key={date} value={date}>
                  {taskTime(date)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>
          Current workload · {panel.volume.openOrders} open orders ·{' '}
          {panel.volume.staff} active staff · {panel.volume.reviews} product
          reviews
        </p>
      </div>
      {role === 'Super Admin' && proofStatus && (
        <div className="space-y-1 rounded-xl border bg-[#fff5df] p-4">
          <h3 className="font-bold">Private seller documents</h3>
          <p>
            {proofStatus === 'encrypted'
              ? 'The key for new uploads is set. Earlier files may still use the old format.'
              : proofStatus === 'blocked'
                ? 'Uploads are blocked. Ask the service owner to check the private document key.'
                : 'Local preview uses the old format. Use sample documents only. The service owner needs to set a private document key before release.'}
          </p>
          <p>
            Staff views of originals and bank details recorded in the past seven
            days · {panel.proofAccesses}
          </p>
          <Link
            className="inline-flex items-center min-h-11 underline font-semibold"
            href="/admin/activity"
          >
            Check activity history
          </Link>
        </div>
      )}
      <div className="divide-y rounded-xl bg-white border px-4">
        {list.map((key) => {
          const next = controlStatus(
            panel.settings,
            key,
            at,
            setup,
            shop,
            role,
          );
          const before = controlStatus(
            panel.settings,
            key,
            now,
            setup,
            shop,
            role,
          );
          return (
            <article key={key} className="py-3">
              <div className="flex flex-wrap gap-2 items-center justify-between">
                <h3 className="font-bold">{features[key].name}</h3>
                <strong
                  className={
                    next.status === 'Allowed'
                      ? 'text-[#1b583c]'
                      : 'text-[#8b4218]'
                  }
                >
                  {next.status}
                </strong>
              </div>
              <p>{next.detail}</p>
              {at !== now && before.status !== next.status && (
                <p className="font-semibold">Now · {before.status}</p>
              )}
              {next.status === 'Allowed' && (
                <p className="text-[#465573]">{examples[key][1]}</p>
              )}
            </article>
          );
        })}
        {!list.length && (
          <p className="py-4">No features match for this role.</p>
        )}
      </div>
    </div>
  );
}
