import { parseSpeed, type SpeedOptions } from '../performance/options';
import { parseSellerMenu, type SellerMenuChoice } from '../sellers/account-shortcuts';
import type { SpeedReport } from '../performance/metrics';
import {
  cartField,
  cartSettings,
  type CartSettings,
} from '../cart/control-options';
import {
  reviewField,
  reviewSettings,
  type ReviewSettings,
} from '../reviews/options';
import {
  recipientDefaults,
  parseRecipientIdeas,
  type RecipientIdea,
} from '../catalog/recipient-ideas';
import {
  catalogField,
  catalogSettings,
  type CatalogSettings,
} from '../catalog/display-options';
import {
  fulfilmentFields,
  isFulfilmentField,
  type FulfilmentFields,
  parseExtraSteps,
  type ExtraStep,
} from './packing';
import { parsePackingExamples, type PackingExample } from './packing-examples';
import { parseReturnWindows, standardWindows, type ReturnWindows } from '../returns/windows';
// Shared by the settings editor and the server. Register only working controls.
// A switch grants no authority. Each workflow still checks its own permissions.
export const defaultChecks = [
  'Match each item, size and colour to the order.',
  'Count the pieces and check for damage.',
  'Protect the items and match the parcel to the order number.',
];

export const bankReminderTimes = {
  registration: 'After registration',
  sale: 'After the first sale',
  earnings: 'When earnings are ready',
} as const;
export type BankReminderTime = keyof typeof bankReminderTimes;

export const features = {
  sellerAccountMenu: {
    update: 14, area: 'Sellers', name: 'Seller Studio account menu', enabled: true, shops: true,
    description: 'Choose what sellers see when they select their shop photo or initials.',
    on: 'Show the chosen shortcuts on phones and computers. Each seller sees only the tools they can use.',
    off: 'Use the simple account menu. Keep seller pages, account security and sign out available.',
  },
  accountDropdown: {
    update: 14, area: 'Customers', name: 'Account dropdown', enabled: true, shops: false,
    description: 'Let signed-in shoppers open their account shortcuts from the shop header.',
    on: 'Show the menu on phones and computers. Seller and staff links follow the person’s access.',
    off: 'Customers go straight to their dashboard. Staff without a customer role can sign out in the header.',
  },
  earlyBankDetails: {
    update: 14, area: 'Sellers', name: 'Bank details at registration', enabled: true, shops: false,
    description: 'Let both types of seller add a bank account as soon as they send their application.',
    on: 'Offer Add now or Add later. Sellers can finish registration either way.',
    off: 'Wait until shop approval for new bank accounts. Keep reviews, corrections and payouts open.',
  },
  bankReminders: {
    update: 14, area: 'Sellers', name: 'Bank reminders', enabled: true, shops: true,
    description: 'Choose when Seller Studio starts reminding sellers to add a bank account.',
    on: 'Show one reminder at a time. Stop when details are submitted. No emails are sent.',
    off: 'Hide reminders. Earnings still shows payment checks and any fixes needed.',
  },
  bankProofRemoval: {
    update: 14, area: 'Sellers', name: 'Remove a bank document', enabled: true, shops: true,
    description: 'Let sellers take back an unverified first bank submission from Earnings.',
    on: 'Remove the account and file from review. Keep private history and all payment checks.',
    off: 'Pause new removals. Sellers can still replace a wrong file. Verified accounts stay protected.',
  },
  websitePerformance: {
    update: 14,
    area: 'System & maintenance',
    name: 'Website performance',
    enabled: true,
    shops: false,
    description: 'Make pages lighter and see when the homepage, Shop or photos take too long.',
    on: 'Use the saved speed settings across the marketplace. Keep original photos and all checks.',
    off: 'Use standard photos and separate page reads. Pause new photo jobs and measurements. Keep originals and completed orders.',
  },
  opening: {
    update: 1,
    area: 'Sellers',
    name: 'Automatic shop opening',
    enabled: true,
    shops: true,
    description:
      'Allow Super Admin to choose automatic opening for each eligible maker.',
    on: 'Manual stays the first choice. Each shop still needs approval, consent and a published product.',
    off: 'New approvals and first publications use manual opening. Open shops stay open.',
  },
  prices: {
    update: 2,
    area: 'Products & catalogue',
    name: 'Price-only requests',
    enabled: true,
    shops: true,
    description:
      'Let sellers ask for a price change without submitting a full product edit.',
    on: 'Sellers can send a price for review. Published prices still need approval.',
    off: 'Stop new price-only requests. Keep current offers, savings, drafts and submitted reviews.',
  },
  makerRequests: {
    update: 3,
    area: 'Sellers',
    name: 'Registered seller requests · practice only',
    enabled: true,
    shops: true,
    description:
      'Allow active makers to try the upgrade with sample details in a test workspace.',
    on: 'Practice only. This cannot turn on live upgrades or collect a fee.',
    off: 'Pause new practice requests. Allow corrections, earlier receipts and scheduled reviews to continue.',
  },
  upgradeAssistance: {
    update: 3,
    area: 'Marketplace',
    name: 'Staff help with practice upgrades',
    enabled: true,
    shops: true,
    description:
      'Let a maker give a staff member permission to help with a practice request.',
    on: 'The maker chooses who can help and still checks and submits the request.',
    off: 'Stop new permissions and staff edits. Makers can still remove access or finish on their own.',
  },
  gifts: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Find a gift',
    enabled: true,
    shops: false,
    description:
      'Help shoppers choose an occasion, interest, budget and dispatch speed.',
    on: 'Visitors can use the guide without an account. Each question can be skipped.',
    off: 'Remove the guide. Standard shop filters and shared product searches still work.',
  },
  staffShortcuts: {
    update: 5,
    area: 'Staff & permissions',
    name: 'Staff link in the shop',
    enabled: true,
    shops: false,
    description:
      'Show staff a direct link to their dashboard in the shop header and phone menu.',
    on: 'Only signed-in staff see this shortcut. The dashboard checks access again.',
    off: 'Hide the shop shortcut. Staff can still open Admin directly. Staff with customer access can also use My account.',
  },
  approvalCentre: {
    update: 5,
    area: 'Staff & permissions',
    name: 'Approval Centre on Today',
    enabled: true,
    shops: false,
    description:
      'Show Super Admin which payments, refunds and promotions need review.',
    on: 'Super Admin can open each review queue from Today. The usual checks still apply.',
    off: 'Hide the summary on Today. Keep the review queues and all required checks.',
  },
  draftRemoval: {
    update: 6,
    area: 'Sellers',
    name: 'Remove private drafts',
    enabled: true,
    shops: true,
    description:
      'Let sellers move an unfinished product to Older drafts and restore it later.',
    on: 'Sellers can remove their private drafts from the active list. Photos and answers stay saved.',
    off: 'Keep editing and restoring available. No new drafts can be moved to Older drafts.',
  },
  holidayMode: {
    update: 6,
    area: 'Sellers',
    name: 'Shop holiday mode',
    enabled: true,
    shops: true,
    description: 'Let a seller take a break from new orders.',
    on: 'The seller can pause orders and reopen the shop. Existing orders still need care.',
    off: 'Stop new breaks. Shops already on a break stay closed until the seller reopens them.',
  },
  listingGuides: {
    update: 7,
    area: 'Products & catalogue',
    name: 'Brand choices and size examples',
    enabled: true,
    shops: true,
    description:
      'Help sellers enter their brand and understand the size chart in Add product.',
    on: 'Show brand shortcuts and sample measurements in centimetres and inches.',
    off: 'Keep brand and size fields and saved answers. Hide the shortcuts and examples.',
  },
  sizeFilters: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Shop by size',
    enabled: true,
    shops: false,
    description: 'Help buyers find items in a size the seller offers.',
    on: 'Use size choices from published products when shoppers narrow their search.',
    off: 'Hide the size filter and ignore old size links. Buyers can still pick a size on each product.',
  },
  sizeChartImages: {
    update: 7,
    area: 'Products & catalogue',
    name: 'Size chart photos',
    enabled: true,
    shops: true,
    description:
      'Let a seller add a size chart photo apart from the product photos.',
    on: 'Shoppers can see approved charts beside the size choices.',
    off: 'Hide chart photos and stop new ones. Keep saved photos and written sizes.',
  },
  twoStepSetup: {
    update: 8,
    area: 'Security & privacy',
    name: 'Set up two-step sign-in',
    enabled: true,
    shops: false,
    description: 'Let people add an extra sign-in step to their own account.',
    on: 'People can choose to set up the extra step after proving who they are.',
    off: 'Pause new optional setups. Keep current checks, required steps and account recovery.',
  },
  registrationWithdrawal: {
    update: 8,
    area: 'Security & privacy',
    name: 'Remove submitted registration files',
    enabled: true,
    shops: false,
    description: 'Let applicants take a wrong file out of an open application before it is verified.',
    on: 'Allow removal when the seller submits their changes. Keep the review history. Required files still need to be supplied.',
    off: 'Pause new removals. Sellers can still clear drafts and replace files. Earlier removals stay in effect.',
  },
  accountProtection: {
    update: 8,
    area: 'Security & privacy',
    name: 'Account safety shortcuts',
    enabled: true,
    shops: false,
    description:
      'Show customers how to review sign-in options and manage their personal information.',
    on: 'Add sign-in and privacy links to My account. Sign-in and document protections stay in force.',
    off: 'Remove the extra links. Security and privacy tools stay available in account settings.',
  },
  orderFilters: {
    update: 9,
    area: 'Customers',
    name: 'Payment and parcel filters',
    enabled: true,
    shops: false,
    description:
      'Help customers find payments to check and orders split across shops.',
    on: 'Show two more filters in My orders. Customers see each shop’s parcel separately.',
    off: 'Use the standard order filters. Payment tasks, tracking, returns and refunds stay available.',
  },
  returnExtensions: {
    update: 9,
    area: 'Returns & refunds',
    name: 'Extra time for returns',
    enabled: false,
    shops: false,
    description: 'Give buyers more time for returns, exchanges and damage reports on new orders.',
    on: 'Use the saved times for all shops. Older orders and replacements keep their original times. Payout dates stay the same.',
    off: `Use ${standardWindows.generalRequestWindowDays} days for eligible returns, ${standardWindows.sealedGoodsWindowDays} days for sealed items and ${standardWindows.deliveryDamageEvidenceWindowHours} hours for damage reports on new orders. Keep earlier promises.`,
  },
  orderChanges: {
    update: 9,
    area: 'Customers',
    name: 'Packing change requests',
    enabled: true,
    shops: true,
    description: 'Let a buyer ask for a free packing change before pickup.',
    on: 'The shop must review the request. The price, items and delivery address stay the same.',
    off: 'Stop new requests. Buyers, sellers and staff can still finish an open request.',
  },
  reviewTags: {
    update: 10,
    area: 'Reviews & trust',
    name: 'Quick review tags',
    enabled: true,
    shops: false,
    description:
      'Let a verified buyer choose short phrases to describe an item.',
    on: 'Buyers can pick tags to say what went well or what could be better.',
    off: 'Stop adding new tags. Keep past reviews and approved tags.',
  },
  reviews: {
    update: 10,
    area: 'Reviews & trust',
    name: 'New product reviews',
    enabled: true,
    shops: false,
    description: 'Let customers rate products from their delivered orders.',
    on: 'Verified buyers can submit a rating for each eligible item. Reviews still go through checks.',
    off: 'Stop new ratings, comments and photos. Keep existing reviews, replies and support open.',
  },
  cartSelection: {
    update: 11,
    area: 'Shopping & checkout',
    name: 'Choose items in the cart',
    enabled: true,
    shops: false,
    description: 'Let buyers choose items or shops to pay for now.',
    on: 'Only the chosen items go to checkout. The rest stay in the cart.',
    off: 'Use the full cart for new checkouts. Keep saved items and past orders.',
  },
  orders: {
    update: 11,
    area: 'Shopping & checkout',
    name: 'New orders',
    enabled: true,
    shops: false,
    description:
      'Control checkout for all shops, including Buy now and cash on delivery.',
    on: 'Customers can order when the shop, stock, delivery and payment checks pass.',
    off: 'Stop new orders across all shops. Keep carts, receipts, existing payments, deliveries, returns and refunds.',
  },
  productCompare: {
    update: 12,
    area: 'Products & catalogue',
    name: 'Compare products',
    enabled: true,
    shops: false,
    description: 'Help a buyer see up to three products side by side.',
    on: 'Show current public details for the chosen products. Buyers can share a link.',
    off: 'Hide the comparison tools and close comparison links. Product pages stay open.',
  },
  shopSearch: {
    update: 12,
    area: 'Products & catalogue',
    name: 'Search within a shop',
    enabled: true,
    shops: true,
    description:
      'Let visitors find a product by name or category inside one maker’s shop.',
    on: 'Visitors can search in English or Nepali and narrow results to items they can order.',
    off: 'Show all public items from the maker. Old search links open the full collection.',
  },
  invoicePrinting: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Shop invoice printing',
    enabled: false,
    shops: true,
    description: 'Choose the paper and number of copies for a shop invoice.',
    on: 'Buyers can print their invoice on the paper you choose. The shop name and amounts stay the same.',
    off: 'Print one A4 copy. Keep the original invoice and all its details.',
  },
  packingSlips: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Print packing slips',
    enabled: true,
    shops: true,
    description: 'Give sellers a paper list of what to put in a parcel.',
    on: 'Sellers can print the items and packing instructions for their own shop.',
    off: 'Hide the print option. Sellers can still prepare orders on screen.',
  },
  upgradeReview: {
    update: 3,
    area: 'Sellers',
    name: 'Registered seller readiness review',
    enabled: false,
    shops: true,
    description:
      'Check what a maker needs before they can sell as a registered business.',
    on: 'A maker can ask Super Admin to check their proof, bank details, products and unsettled payments. The shop stays as it is.',
    off: 'Stop new requests. Staff and makers can still finish existing reviews and read earlier decisions.',
  },
  sizeGuideLibrary: {
    update: 7,
    area: 'Products & catalogue',
    name: 'Reuse size guides',
    enabled: true,
    shops: true,
    description:
      'Copy a checked size guide to another draft from the same shop.',
    on: 'Sellers can start with a saved guide and check that it fits the new item.',
    off: 'Stop making copies. Guides already saved stay on the product.',
  },
  brandManagement: {
    update: 7,
    area: 'Products & catalogue',
    name: 'Manage brand names',
    enabled: true,
    shops: false,
    description:
      'Super Admin can check new names and group spelling differences under one brand.',
    on: 'Review names before grouping them. Products stay with their sellers.',
    off: 'Stop changes. Keep earlier decisions and the names shoppers already see.',
  },
  brandFilters: {
    update: 7,
    area: 'Products & catalogue',
    name: 'Filter by brand',
    enabled: true,
    shops: false,
    description:
      'Help shoppers narrow a list by the brand on a published product.',
    on: 'Show available brands in the shop filters.',
    off: 'Hide the filter and ignore brand choices in old links. Keep saved brands.',
  },
  deliveryChanges: {
    update: 9,
    area: 'Customers',
    name: 'Correct delivery details',
    enabled: true,
    shops: true,
    description:
      'Let signed-in buyers correct eligible cash orders before packing starts.',
    on: 'Customers can check and confirm a correction within the same municipality. The delivery charge must stay the same.',
    off: 'Stop new corrections. Keep saved addresses, past changes and tracking.',
  },
  reviewGallery: {
    update: 10,
    area: 'Reviews & trust',
    name: 'Customer photo gallery',
    enabled: true,
    shops: false,
    description: 'Show approved photos from verified purchases together.',
    on: 'Visitors can browse approved photos for a product in one place.',
    off: 'Hide the gallery. Each approved photo stays with its review.',
  },
  reviewHelpful: {
    update: 10,
    area: 'Reviews & trust',
    name: 'Helpful reviews',
    enabled: true,
    shops: false,
    description: 'Let signed-in shoppers mark a review as helpful.',
    on: 'Count one vote per person on each review.',
    off: 'Stop new votes. Keep earlier counts and let people undo their vote.',
  },
  reviewEdits: {
    update: 10,
    area: 'Reviews & trust',
    name: 'Correct published reviews',
    enabled: true,
    shops: false,
    description: 'Let buyers send corrections to their review and star rating.',
    on: 'Staff check the change. The old review stays visible until the change is approved.',
    off: 'Stop new corrections. Staff can finish checking earlier requests.',
  },
  reviewService: {
    update: 10,
    area: 'Reviews & trust',
    name: 'Service and delivery ratings',
    enabled: true,
    shops: false,
    description:
      'Collect optional service and delivery ratings separately from product stars.',
    on: 'Buyers can share private ratings with staff after delivery.',
    off: 'Stop new scores. Keep earlier scores in staff reports.',
  },
  splitCheckout: {
    update: 11,
    area: 'Shopping & checkout',
    name: 'Send to different addresses',
    enabled: true,
    shops: false,
    description:
      'Guide signed-in shoppers through a separate order for each destination.',
    on: 'Shoppers check the price and confirm each order. Each address gets its own receipt.',
    off: 'Stop new guided orders. Keep confirmed orders and leave the other items in the cart.',
  },
  parcelCodes: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Parcel labels and scanning',
    enabled: true,
    shops: true,
    description:
      'Let sellers print parcel labels and check the right parcel before pickup.',
    on: 'Sellers can scan or enter the code by hand. Checking a parcel does not change tracking.',
    off: 'Stop printing and checking codes. Keep packing slips and past checks.',
  },
  bulkPacking: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Print several parcels',
    enabled: true,
    shops: true,
    description: 'Choose how many parcels sellers can print together.',
    on: 'Sellers check the list before printing. Labels also need parcel codes.',
    off: 'Keep single printing available when the shop can print packing slips.',
  },
  parcelHandover: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Record a pickup receipt',
    enabled: false,
    shops: true,
    description: 'Let sellers record when a courier collects a booked parcel.',
    on: 'The seller checks the parcel, weight and pickup receipt. Courier tracking stays separate.',
    off: 'Stop new receipts. Keep earlier records and courier tracking.',
  },
  reviewHandovers: {
    update: 5,
    area: 'Staff & permissions',
    name: 'Hand work to a teammate',
    enabled: true,
    shops: false,
    description: 'Let staff pass a task to someone who can already open it.',
    on: 'Staff can see who is working on the task and what to do next.',
    off: 'Stop new handovers. Keep the task, current access and history.',
  },
  seasonalGifts: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Gift seasons',
    enabled: true,
    shops: false,
    description:
      'Highlight occasions during the dates you choose in the catalogue.',
    on: 'Shoppers see the current occasions together in the gift guide and occasion list.',
    off: 'Show the usual occasions. Keep dates for later use.',
  },
  discoveryReports: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Gift discovery reports',
    enabled: true,
    shops: false,
    description:
      'See visits to gift pages and products tagged to each occasion.',
    on: 'View groups of at least five visits when the analytics policy allows it.',
    off: 'Hide this report. The site’s data collection rules stay the same.',
  },
  productQuestions: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Ask about a product',
    enabled: true,
    shops: true,
    description: 'Let a shopper start a private conversation about a product.',
    on: 'The buyer and the shop can ask and answer questions. Showing an answer publicly needs permission and a check.',
    off: 'Stop new questions and hide public answers. Keep previous private messages.',
  },
  publicProductAnswers: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Show approved answers',
    enabled: true,
    shops: true,
    description:
      'Help shoppers read answers that have been checked and cleared for sharing.',
    on: 'Show only approved public answers with permission. Private messages stay private.',
    off: 'Hide public answers and pause publishing. Keep private conversations.',
  },
  productQuotes: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Ask for a quote',
    enabled: true,
    shops: true,
    description:
      'Let buyers ask about a custom item or a larger order in private.',
    on: 'The shop can give an estimate. A request does not place an order or take payment.',
    off: 'Stop new quote requests. Buyers and sellers can still read past replies.',
  },
  shopFollowing: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Follow a shop',
    enabled: true,
    shops: true,
    description: 'Keep favourite shops together in the customer account.',
    on: 'Signed-in customers can follow a public shop. Their list stays private.',
    off: 'Stop new follows. Customers can see their saved shops and unfollow them.',
  },
  shopAlerts: {
    update: 12,
    area: 'Reviews & trust',
    name: 'New items from followed shops',
    enabled: true,
    shops: true,
    description: 'Show customers new items in their account.',
    on: 'Customers can see new products from shops they follow. No email or message is sent.',
    off: 'Hide new items in this feed. Saved shops stay on the list.',
  },
  shopSharing: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Share a shop',
    enabled: true,
    shops: true,
    description: 'Let visitors copy the public link or show a shop QR code.',
    on: 'Visitors can share the public shop page.',
    off: 'Hide sharing tools. Public shop links still work.',
  },
  reviewReminders: {
    update: 10,
    area: 'Reviews & trust',
    name: 'Review reminders',
    enabled: true,
    shops: false,
    description: 'Remind customers about reviews in My orders after delivery.',
    on: 'Customers can choose when to see the prompt again or hide it. No email or text is sent.',
    off: 'Hide reminders. Customers can still open an eligible review themselves.',
  },
  warehouseCustody: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Parcel storage',
    enabled: false,
    shops: true,
    description:
      'Record where a ready parcel is kept before pickup. Only Super Admin can check it in.',
    on: 'Super Admin can place a parcel in a bin. Pickup waits until the parcel is released. This does not change stock or ownership.',
    off: 'Stop new storage and moves. Keep the history and let Super Admin release stored parcels.',
  },
  listingHelp: {
    update: 6,
    area: 'AI & assistance',
    name: 'Ask staff for listing help',
    enabled: true,
    shops: true,
    description: 'Let a seller ask the team for help with a product draft.',
    on: 'Sellers can send a draft to the team for help. The usual review still applies.',
    off: 'Pause new requests. Keep saved drafts, earlier requests and staff replies.',
  },
  listingTemplates: {
    update: 6,
    area: 'Sellers',
    name: 'Start with an existing listing',
    enabled: true,
    shops: true,
    description:
      'Copy details from one of your own products or drafts into a new private draft.',
    on: 'The seller checks the new draft, adds photos and verifies stock before submitting it.',
    off: 'Stop new copies. Sellers can keep editing their drafts and published items.',
  },
  helpChoose: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Help me choose',
    enabled: true,
    shops: false,
    description: 'Guide customers comparing two or three products.',
    on: 'Show the lowest available price or shortest preparation time for the selected items within a budget.',
    off: 'Hide suggestions. The comparison table still works.',
  },
  sellerConversion: {
    update: 3,
    area: 'Sellers',
    name: 'Registered shop activation',
    enabled: false,
    shops: true,
    description: 'Start a checked change for the same shop and owner.',
    on: 'Each shop still needs checks, signed terms, fee clearance and final review.',
    off: 'Stop new requests and activation. Keep corrections, cancellation, quotes and history.',
  },
  conversionAssistance: {
    update: 3,
    area: 'Marketplace',
    name: 'Staff help with registered shop activation',
    enabled: true,
    shops: true,
    description:
      'Let the owner invite a staff member to help with a real registration request.',
    on: 'When registration is open, the owner can invite staff to leave a note. Only the owner can accept and submit.',
    off: 'Stop new invites and staff notes. Keep earlier notes. Owners can remove access and continue on their own.',
  },
  conversionPayments: {
    update: 3,
    area: 'Marketplace',
    name: 'Registered seller fee payments',
    enabled: false,
    shops: true,
    description:
      'Match a verified company bank credit to one approved seller fee.',
    on: 'Check the owner, exact amount and reference. Free requests still need no payment.',
    off: 'Pause new fee instructions and matching. Keep previous quotes, credits and open finance work.',
  },
  proofMaintenance: {
    update: 8,
    area: 'Security & privacy',
    name: 'Protect older documents',
    enabled: false,
    shops: false,
    description:
      'Check recovery and make protected copies of older seller proofs.',
    on: 'Test recovery and approve each copy. Keep the original so the document can be recovered.',
    off: 'Pause new checks and copies. Keep access checks, saved copies and history.',
  },
  orderAdjustments: {
    update: 9,
    area: 'Orders & fulfilment',
    name: 'Change quantity or payment before packing',
    enabled: false,
    shops: true,
    description:
      'Let buyers change how many items they want or how to pay. They see the new total first.',
    on: 'Only eligible cash orders qualify. The shop must agree and the buyer must check the new total.',
    off: 'Block new changes. Existing orders and their receipts stay available.',
  },
  reviewRewards: {
    update: 10,
    area: 'Promotions & rewards',
    name: 'Points for verified reviews',
    enabled: false,
    shops: false,
    description:
      'Offer the same number of points for any rating on an eligible purchase.',
    on: 'Buyers can choose the offer. Check the available loyalty budget and claim limits first.',
    off: 'Stop new offers. Keep previous awards and their records.',
  },
  customProduction: {
    update: 12,
    area: 'Orders & fulfilment',
    name: 'Custom work for an order',
    enabled: false,
    shops: true,
    description:
      'Let a shop and buyer agree on the design for a made-to-order item.',
    on: 'Use a matching paid order. The buyer checks the exact design before work starts.',
    off: 'Pause new designs, order links and starts. The shop can finish work it already started. Buyers can still withdraw unanswered requests.',
  },
  combinedShipping: {
    update: 11,
    area: 'Delivery & logistics',
    name: 'Send parcels together',
    enabled: false,
    shops: false,
    description: 'Check whether sealed parcels at one site can share a pickup.',
    on: 'Check the paid order, site, parcel weights and partner first. Keep each parcel receipt.',
    off: 'Stop new groups. Keep tracking and existing handovers.',
  },
  warehouseInventory: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Warehouse stock',
    enabled: false,
    shops: true,
    description: 'Keep a count of each shop’s items at each storage site.',
    on: 'Use checked bins and record each movement. The shop still owns its items.',
    off: 'Stop new intake. Keep stock history and allow safe returns and releases.',
  },
  packing: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Seller packing checklist',
    enabled: false,
    shops: true,
    description:
      'Choose what sellers check before pickup. Add illustrations to show how to pack.',
    on: 'Sellers must tick each required step for the items they select. This also applies to orders still being packed.',
    off: 'Remove the extra checklist. Weight, payment and pickup checks still apply.',
  },
  discoveryFilters: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Shop filters and counts',
    enabled: true,
    shops: false,
    description:
      'Choose filter names and order. Show counts, verified origin and checked materials.',
    on: 'Buyers see your filter names and order. They can check matches before choosing.',
    off: 'Use the usual names and order. Hide extra counts, origin and materials. Ignore those two choices in old links.',
  },
  recipientIdeas: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Gift ideas by recipient',
    enabled: true,
    shops: false,
    description:
      'Choose the names and tips people see when looking for a gift.',
    on: 'Shoppers can choose who the gift is for or skip this step.',
    off: 'Skip the recipient question. Other gift choices stay available.',
  },
  relatedListings: {
    update: 12,
    area: 'Products & catalogue',
    name: 'More from this shop',
    enabled: true,
    shops: true,
    description: 'Choose how many other products to show on a product page.',
    on: 'Show other published products with photos from the same shop.',
    off: 'Hide these suggestions. People can still visit the shop. Orders and saved items stay the same.',
  },
  shopStories: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Meet the maker',
    enabled: true,
    shops: true,
    description: 'Show the shop’s story and workshop after the products.',
    on: 'Shoppers can read the reviewed story and see workshop photos and links.',
    off: 'Hide this extra section. Keep the shop name and products.',
  },
  mediaZoom: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Zoom in on photos',
    enabled: true,
    shops: true,
    description: 'Let shoppers enlarge public product and workshop photos.',
    on: 'Buyers can look closely at the work.',
    off: 'Keep the usual photos without the zoom tool.',
  },
  buyerCollections: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Organise saved items',
    enabled: true,
    shops: false,
    description: 'Let signed-in shoppers group saved pieces in private lists.',
    on: 'Shoppers can create private lists and add saved items.',
    off: 'Stop new lists and additions. Keep earlier lists and allow removal.',
  },
  shopReports: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Report a shop',
    enabled: true,
    shops: true,
    description: 'Let a signed-in customer tell staff about a shop concern.',
    on: 'Staff can review new reports privately.',
    off: 'Stop new reports. Keep previous reports and regular support available.',
  },
  shopAnalytics: {
    update: 12,
    area: 'Reviews & trust',
    name: 'Shop activity',
    enabled: true,
    shops: true,
    description: 'Show sellers a summary of interest in their shop.',
    on: 'A seller sees totals for their own shop.',
    off: 'Hide the summary. Keep saved records and the current data collection rules.',
  },
  cartLimits: {
    update: 11,
    area: 'Shopping & checkout',
    name: 'Cart limits',
    enabled: true,
    shops: false,
    description: 'Choose how many lines and pieces shoppers can buy at once.',
    on: 'Keep earlier carts. Ask buyers to adjust large orders before checkout.',
    off: 'Use the standard limits of 20 lines and 10 pieces per line. Keep saved carts.',
  },
  ncmWeights: {
    update: 11,
    area: 'Delivery & logistics',
    name: 'NCM weight charges',
    enabled: false,
    shops: false,
    description:
      'Set the weight covered by the delivery price and the charge for extra weight.',
    on: 'Use the approved weights and charges for new quotes.',
    off: 'Off uses the existing delivery rates. Pause stops new NCM quotes. Keep earlier orders unchanged.',
  },
  deliverySubsidy: {
    update: 11,
    area: 'Delivery & logistics',
    name: 'Delivery discounts',
    enabled: false,
    shops: true,
    description:
      'Set how much the marketplace pays towards delivery and a total spending limit.',
    on: 'Every shop in the order must qualify. Past discounts count towards the limit, even after cancellation.',
    off: 'Stop new discounts. Keep delivery charges and discounts already agreed.',
  },
  preparationCalendar: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Packing reminders',
    enabled: false,
    shops: true,
    description: 'Tell shops when to start work and staff when to follow up.',
    on: 'Show earlier reminders for eligible orders. Existing deadlines still apply.',
    off: 'Stop extra reminders. Keep order deadlines and open work.',
  },
  packingPhotos: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Private packing photos',
    enabled: false,
    shops: true,
    description: 'Ask for a private photo when an item needs extra care.',
    on: 'Sellers must add the required photos before finishing eligible packing.',
    off: 'Stop new photo requirements. Keep earlier evidence private.',
  },
  assistedPacking: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Staff help with packing',
    enabled: false,
    shops: true,
    description: 'Let a seller invite staff to help start one order.',
    on: 'The seller controls permission. Staff can only start the agreed work.',
    off: 'Stop new invitations and staff starts. Keep history and let the seller remove access.',
  },
  bulkPreparation: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Start several orders',
    enabled: false,
    shops: true,
    description:
      'Let a shop check several orders before starting work together.',
    on: 'Show which orders can start and which ones need attention.',
    off: 'Start orders one at a time. Keep work already started.',
  },
  warehouseBilling: {
    update: 13,
    area: 'Orders & fulfilment',
    name: 'Warehouse bills',
    enabled: false,
    shops: true,
    description:
      'Set a fee for each new lot received with the seller’s agreement.',
    on: 'Keep the price agreed at intake. The shop owner must agree in Earnings before a bill is issued. There is no automatic deduction.',
    off: 'Stop new bills. Keep existing bills, credits and reports.',
  },
  bulkBooking: {
    update: 13,
    area: 'Delivery & logistics',
    name: 'Book several pickups',
    enabled: true,
    shops: true,
    description: 'Choose who can book pickups together and how many at a time.',
    on: 'Staff still need permission for each pickup.',
    off: 'Book one pickup at a time. Keep earlier bookings.',
  },
  verifyListingFacts: {
    update: 4,
    area: 'Products & catalogue',
    name: 'Check product facts',
    enabled: true,
    shops: false,
    description:
      'Let Super Admin check the origin and materials during product review.',
    on: 'Match each claim to the evidence before confirming it.',
    off: 'Stop new checks. Keep approved facts until they are replaced.',
  },
} as const;
export type Feature = keyof typeof features;
// A narrower setting cannot open a workflow that is closed for this shop.
export const requires: Partial<Record<Feature, Feature>> = {
  recipientIdeas: 'gifts',
  deliverySubsidy: 'orders',
  bulkPreparation: 'packingSlips',
  warehouseBilling: 'warehouseInventory',
  conversionAssistance: 'sellerConversion',
  conversionPayments: 'sellerConversion',
  reviewRewards: 'reviews',
  customProduction: 'productQuotes',
  warehouseInventory: 'warehouseCustody',
  orderAdjustments: 'orders',
  reviewService: 'reviews',
  splitCheckout: 'cartSelection',
  parcelCodes: 'packingSlips',
  bulkPacking: 'packingSlips',
  parcelHandover: 'parcelCodes',
  publicProductAnswers: 'productQuestions',
  productQuotes: 'productQuestions',
  shopAlerts: 'shopFollowing',
  reviewReminders: 'reviews',
  helpChoose: 'productCompare',
  reviewTags: 'reviews',
  upgradeAssistance: 'makerRequests',
};

export const featureKeys = Object.keys(features) as Feature[];
export type GiftOptions = {
  title: string;
  nepali: string;
  budgets: string;
  readyDays: number;
};
export const giftDefaults: GiftOptions = {
  title: 'Find a gift',
  nepali: 'उपहार खोज्नुहोस्',
  budgets: '500, 1500, 3000',
  readyDays: 7,
};

export function giftAmounts(budgets: string) {
  return budgets ? budgets.split(',').map((item) => Number(item.trim())) : [];
}

function parseGifts(value: GiftOptions | undefined) {
  if (value === undefined) return { ...giftDefaults };
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).some((key) => !Object.hasOwn(giftDefaults, key))
  )
    throw new RangeError('Check the gift guide settings.');
  const { title, nepali, budgets, readyDays } = value;
  if (
    [title, nepali].some(
      (label) =>
        typeof label !== 'string' ||
        !label.trim() ||
        label.length > 60 ||
        /[\p{Cc}<>]/u.test(label),
    )
  )
    throw new RangeError('Give the gift guide a short name in each language.');
  if (
    typeof budgets !== 'string' ||
    budgets.length > 80 ||
    (budgets &&
      !/^\s*[1-9]\d{0,6}(?:\s*,\s*[1-9]\d{0,6}){0,4}\s*$/.test(budgets))
  )
    throw new RangeError(
      'Use up to five whole rupee amounts, like 500, 1500, 3000.',
    );
  const amounts = giftAmounts(budgets);
  if (amounts.some((amount, i) => i > 0 && amount <= amounts[i - 1]))
    throw new RangeError('List budgets from low to high without repeats.');
  if (!Number.isInteger(readyDays) || readyDays < 0 || readyDays > 30)
    throw new RangeError('Choose a whole number of days from 0 to 30.');
  return {
    title: title.trim(),
    nepali: nepali.trim(),
    budgets: amounts.join(', '),
    readyDays,
  };
}

const pointFields = [
  'reviewPoints',
  'reviewDailyPoints',
  'reviewTotalPoints',
  'reviewStartsAt',
  'reviewEndsAt',
] as const;
export type ReviewOffer = Record<(typeof pointFields)[number], number>;

function parseReviewOffer(value: Rule): Partial<ReviewOffer> {
  if (
    value.mode !== 'on' &&
    !pointFields.some((key) => value[key] !== undefined)
  )
    return {};
  if (
    pointFields.some(
      (key) => !Number.isSafeInteger(value[key]) || Number(value[key]) <= 0,
    )
  )
    throw new RangeError(
      'Set the points, both limits and both Nepal dates before offering points.',
    );
  const {
    reviewPoints,
    reviewDailyPoints,
    reviewTotalPoints,
    reviewStartsAt,
    reviewEndsAt,
  } = value as ReviewOffer;
  if (
    reviewPoints > reviewDailyPoints ||
    reviewDailyPoints > reviewTotalPoints ||
    reviewTotalPoints > 2_147_483_647
  )
    throw new RangeError(
      'Allow at least one reward per day. Keep the daily limit within the total point budget.',
    );
  if (reviewStartsAt >= reviewEndsAt || reviewEndsAt > 253402279199999)
    throw new RangeError('Choose an end time after the start.');
  return {
    reviewPoints,
    reviewDailyPoints,
    reviewTotalPoints,
    reviewStartsAt,
    reviewEndsAt,
  };
}

export type Rule = Partial<ReviewOffer> &
  CatalogSettings &
  FulfilmentFields &
  CartSettings &
  ReviewSettings & {
    speed?: SpeedOptions;
    bankReminderTime?: BankReminderTime;
    sellerMenu?: SellerMenuChoice[];
    recipientIdeas?: RecipientIdea[];
    storageFeePaisa?: number;
    superAdminOnly?: boolean;
    gift?: GiftOptions;
    extraSteps?: ExtraStep[];
    packingExamples?: PackingExample[];
    recoveryDays?: number;
    batchLimit?: number;
    allowMultiShop?: boolean;
    responseHours?: number;
    returnWindows?: ReturnWindows;
    mode: 'on' | 'off' | 'paused' | 'selected';
    shops: string[];
    checks: string[];
  };
export type Planned = { at: number; rule: Rule };
export type Setting = {
  revision: string | null;
  rule: Rule;
  planned: Planned | null;
};
export type Change = {
  key: Feature;
  at: number;
  actor: string;
  reason: string;
  request?: { actor: string; at: number; reason: string };
  before: Rule;
  after: Rule;
  starts: number | null;
  cancelled?: boolean;
  replaced?: Planned;
};
// These changes always need a separate decision, even on a one-person team.
// The sender can make that decision. An immediate pause stays available.
const separateDecisions: Feature[] = [
  'returnExtensions',
  'warehouseBilling',
  'deliverySubsidy',
  'ncmWeights',
  'packingPhotos',
  'assistedPacking',
];
export const protectedControls: Feature[] = [
  ...separateDecisions,
  'orders',
  'opening',
  'upgradeReview',
  'twoStepSetup',
  'conversionPayments',
  'sellerConversion',
  'proofMaintenance',
  'orderAdjustments',
  'reviewRewards',
  'customProduction',
  'combinedShipping',
  'warehouseInventory',
];
export function requiresReview(
  key: Feature,
  rule: Rule,
  starts: number | null,
  secondReviewer: boolean,
) {
  return (
    needsConfirmation(key, rule, starts) &&
    (secondReviewer || separateDecisions.includes(key))
  );
}
export function needsConfirmation(
  key: Feature,
  rule: Rule,
  starts: number | null,
) {
  return (
    key === 'twoStepSetup' ||
    (key === 'ncmWeights' && rule.mode === 'off') ||
    (protectedControls.includes(key) &&
      (starts !== null || rule.mode === 'selected' || rule.mode === 'on'))
  );
}
export type ControlProposal = {
  id: string;
  actor: string;
  submitted: number;
  expires: number;
  change: {
    key: Feature;
    rule: Rule;
    reason: string;
    revision: string | null;
    currentStart: number | null;
    starts: number | null;
  };
};
export type Panel = {
  speedReport?: SpeedReport;
  proofAccesses: number;
  secondReviewer: boolean;
  requests: (ControlProposal & { displayName: string })[];
  settings: Record<Feature, Setting>;
  history: Change[];
  shops: { id: string; name: string; packing: number }[];
  volume: { openOrders: number; reviews: number; staff: number };
  now: number;
};
export type PackingList = {
  revision: string;
  checks: string[];
  optional?: string[];
};

export function hasResponseWindow(key: Feature) {
  return key === 'orderChanges' || key === 'orderAdjustments' || key === 'customProduction';
}
export function initialRule(key: Feature): Rule {
  return {
    mode: features[key].enabled ? 'on' : 'off',
    shops: [],
    checks: key === 'packing' ? [...defaultChecks] : [],
    ...(key === 'websitePerformance' ? { speed: parseSpeed(undefined) } : {}),
    ...(key === 'bankReminders' ? { bankReminderTime: 'registration' as const } : {}),
    ...(key === 'sellerAccountMenu' ? { sellerMenu: parseSellerMenu(undefined) } : {}),
    ...fulfilmentFields(key),
    ...cartSettings(key),
    ...reviewSettings(key),
    ...catalogSettings(key),
    ...(key === 'returnExtensions' ? { returnWindows: { ...standardWindows } } : {}),
    ...(key === 'recipientIdeas'
      ? { recipientIdeas: recipientDefaults.map((item) => ({ ...item })) }
      : {}),
    ...(key === 'bulkBooking' ? { batchLimit: 10, superAdminOnly: false } : {}),
    ...(key === 'warehouseBilling' ? { storageFeePaisa: 0 } : {}),
    ...(key === 'gifts' ? { gift: { ...giftDefaults } } : {}),
    ...(key === 'draftRemoval' ? { recoveryDays: 30 } : {}),
    ...(key === 'bulkPacking' ? { batchLimit: 10 } : {}),
    ...(key === 'orderAdjustments' ? { allowMultiShop: false } : {}),
    ...(hasResponseWindow(key) ? { responseHours: 24 } : {}),
  };
}
export function currentSetting(setting: Setting, now: number): Setting {
  return setting.planned && setting.planned.at <= now
    ? { revision: setting.revision, rule: setting.planned.rule, planned: null }
    : setting;
}
export function allowed(rule: Rule, sellerId?: string | null) {
  return (
    rule.mode === 'on' ||
    (rule.mode === 'selected' && !!sellerId && rule.shops.includes(sellerId))
  );
}
export function prerequisites(key: Feature) {
  const chain: Feature[] = [];
  for (let parent = requires[key]; parent; parent = requires[parent]) {
    if (parent === key || chain.includes(parent))
      throw new Error('Circular control dependency.');
    chain.push(parent);
  }
  // The address guide needs item selection and checkout. Pausing orders
  // still leaves the ordinary cart available for saving and selecting.
  if (key === 'splitCheckout') chain.push('orders');
  return chain;
}
export function enabledForShop(
  settings: Panel['settings'],
  key: Feature,
  shop: string,
  at: number,
) {
  return [key, ...prerequisites(key)].every((item) =>
    allowed(currentSetting(settings[item], at).rule, shop),
  );
}

export function isFeature(value: unknown): value is Feature {
  return typeof value === 'string' && Object.hasOwn(features, value);
}
export function parseRule(key: Feature, value: unknown): Rule {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).some(
      (k) =>
        !['mode', 'shops', 'checks'].includes(k) &&
        !isFulfilmentField(key, k) &&
        !cartField(key, k) &&
        !reviewField(key, k) &&
        !catalogField(key, k) &&
        !(key === 'returnExtensions' && k === 'returnWindows') &&
        !(key === 'recipientIdeas' && k === 'recipientIdeas') &&
        !(
          key === 'bulkBooking' && ['batchLimit', 'superAdminOnly'].includes(k)
        ) &&
        !(key === 'warehouseBilling' && k === 'storageFeePaisa') &&
        !(
          key === 'packing' &&
          (k === 'extraSteps' || k === 'packingExamples')
        ) &&
        !(key === 'websitePerformance' && k === 'speed') &&
        !(key === 'bankReminders' && k === 'bankReminderTime') &&
        !(key === 'sellerAccountMenu' && k === 'sellerMenu') &&
        !(key === 'gifts' && k === 'gift') &&
        !(key === 'draftRemoval' && k === 'recoveryDays') &&
        !(
          key === 'reviewRewards' && pointFields.some((field) => field === k)
        ) &&
        !(key === 'orderAdjustments' && k === 'allowMultiShop') &&
        !(hasResponseWindow(key) && k === 'responseHours') &&
        !(key === 'bulkPacking' && k === 'batchLimit'),
    )
  )
    throw new RangeError('Check the feature settings.');
  const {
    mode,
    shops,
    checks,
    storageFeePaisa = 0,
    superAdminOnly = false,
    recoveryDays = 30,
    batchLimit = 10,
    responseHours = 24,
    allowMultiShop = false,
    bankReminderTime = 'registration',
  } = value as Rule;
  if (key === 'bankReminders' && (typeof bankReminderTime !== 'string' || !Object.hasOwn(bankReminderTimes, bankReminderTime)))
    throw new RangeError('Choose when bank reminders should start.');
  if (key === 'orderAdjustments' && typeof allowMultiShop !== 'boolean')
    throw new RangeError(
      'Choose whether to allow changes to orders from several shops.',
    );
  if (
    hasResponseWindow(key) &&
    (!Number.isInteger(responseHours) ||
      responseHours < 1 ||
      responseHours > 24)
  )
    throw new RangeError('Choose a whole number of hours from 1 to 24.');
  if (
    (key === 'bulkPacking' || key === 'bulkBooking') &&
    (!Number.isInteger(batchLimit) || batchLimit < 2 || batchLimit > 20)
  )
    throw new RangeError(
      key === 'bulkBooking'
        ? 'Choose 2 to 20 pickups at once.'
        : 'Choose 2 to 20 parcels per print job.',
    );
  if (key === 'bulkBooking' && typeof superAdminOnly !== 'boolean')
    throw new RangeError('Choose who can book several pickups.');
  if (
    key === 'warehouseBilling' &&
    (!Number.isSafeInteger(storageFeePaisa) ||
      storageFeePaisa < 0 ||
      storageFeePaisa > 1000000)
  )
    throw new RangeError(
      'Enter a fee from Rs 0 to Rs 10,000 with up to two decimal places.',
    );
  if (
    key === 'draftRemoval' &&
    (!Number.isInteger(recoveryDays) || recoveryDays < 1 || recoveryDays > 365)
  )
    throw new RangeError('Choose a whole number of days from 1 to 365.');
  if (
    !['on', 'off', 'paused', 'selected'].includes(mode) ||
    typeof mode !== 'string'
  )
    throw new RangeError('Choose who can use this feature.');
  if (
    !Array.isArray(shops) ||
    (mode === 'selected'
      ? !features[key].shops || !shops.length
      : shops.length > 0) ||
    shops.length > 100 ||
    new Set(shops).size !== shops.length ||
    shops.some((id) => typeof id !== 'string' || !id.trim() || id.length > 150)
  )
    throw new RangeError('Select between 1 and 100 different shops.');
  if (
    !Array.isArray(checks) ||
    (key === 'packing'
      ? !checks.length || checks.length > 12
      : checks.length > 0) ||
    checks.some(
      (line) =>
        typeof line !== 'string' ||
        !line.trim() ||
        line.length > 140 ||
        /[\p{Cc}<>]/u.test(line),
    )
  )
    throw new RangeError(
      'Use 1 to 12 short packing steps, up to 140 characters each.',
    );
  const clean = checks.map((line) => line.trim());
  const extraSteps = parseExtraSteps(
    (value as Rule).extraSteps === undefined ? [] : (value as Rule).extraSteps,
    clean,
  );
  if (new Set(clean).size !== clean.length)
    throw new RangeError('Remove repeated packing steps.');
  const packingExamples = parsePackingExamples(
    (value as Rule).packingExamples,
    [...clean, ...extraSteps.map((step) => step.text)],
  );
  return {
    mode,
    shops: [...shops].sort(),
    checks: clean,
    ...fulfilmentFields(key, value as Rule),
    ...cartSettings(key, value as Rule),
    ...reviewSettings(key, value as Rule),
    ...catalogSettings(key, value as Rule),
    ...(key === 'returnExtensions' ? { returnWindows: parseReturnWindows((value as Rule).returnWindows) } : {}),
    ...(key === 'recipientIdeas'
      ? { recipientIdeas: parseRecipientIdeas((value as Rule).recipientIdeas) }
      : {}),
    ...(key === 'bulkBooking' ? { batchLimit, superAdminOnly } : {}),
    ...(key === 'warehouseBilling' ? { storageFeePaisa } : {}),
    ...(extraSteps.length ? { extraSteps } : {}),
    ...(packingExamples.length ? { packingExamples } : {}),
    ...(key === 'websitePerformance' ? { speed: parseSpeed((value as Rule).speed) } : {}),
    ...(key === 'bankReminders' ? { bankReminderTime } : {}),
    ...(key === 'sellerAccountMenu' ? { sellerMenu: parseSellerMenu((value as Rule).sellerMenu) } : {}),
    ...(key === 'gifts' ? { gift: parseGifts((value as Rule).gift) } : {}),
    ...(key === 'draftRemoval' ? { recoveryDays } : {}),
    ...(key === 'bulkPacking' ? { batchLimit } : {}),
    ...(key === 'orderAdjustments' ? { allowMultiShop } : {}),
    ...(hasResponseWindow(key) ? { responseHours } : {}),
    ...(key === 'reviewRewards' ? parseReviewOffer(value as Rule) : {}),
  };
}
