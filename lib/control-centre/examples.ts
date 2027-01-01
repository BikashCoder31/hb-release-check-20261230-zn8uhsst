import type { Feature } from './features';

// Keep examples beside their translations. Each new control needs an everyday example.
export const examples: Record<
  Feature,
  [titleNe: string, english: string, nepali: string]
> = {
  sellerAccountMenu: [
    'विक्रेताको खाता मेनु',
    'A seller can open Bank details from the shop menu. Verified bank details are still needed before a payout.',
    'विक्रेताले पसलको मेनुबाट बैंक विवरण खोल्न सक्छन्। भुक्तानीअघि बैंक विवरण जाँच गर्नुपर्छ।',
  ],
  accountDropdown: [
    'खाता मेनु',
    'Choose Account, then My orders to find a delivery without leaving the shop first.',
    'डेलिभरी हेर्न खाता मेनुबाट मेरा अर्डरहरू छान्नुहोस्।',
  ],
  earlyBankDetails: [
    'दर्ता गर्दा बैंक विवरण',
    'Send the application today and add a bank account whenever ready.',
    'आज आवेदन पठाउनुहोस् र तयार भएपछि बैंक खाता थप्नुहोस्।',
  ],
  bankReminders: [
    'बैंक विवरण थप्ने सम्झना',
    'Remind a seller after the first sale so there is time to check their account.',
    'खाता जाँच्न समय होस् भनेर पहिलो बिक्रीपछि विक्रेतालाई सम्झाउनुहोस्।',
  ],
  bankProofRemoval: [
    'बैंकको कागजात हटाउने',
    'A seller who sent the wrong bank statement can take it back before verification.',
    'गलत बैंक विवरण पठाएका विक्रेताले प्रमाणीकरणअघि त्यसलाई हटाउन सक्छन्।',
  ],
  websitePerformance: [
    'वेबसाइटको गति',
    'A phone loads a small photo in the Shop. Buyers can still open the larger photo for a closer look.',
    'पसलमा फोनले सानो फोटो देखाउँछ। ग्राहकले चाहिँदा ठूलो फोटो खोल्न सक्छन्।',
  ],
  discoveryFilters: [
    'फिल्टर र सामान सङ्ख्या',
    'Check how many bowls match before choosing a category.',
    'समूह छान्नुअघि कति कचौरा मिल्छन् हेर्नुहोस्।',
  ],
  recipientIdeas: [
    'उपहार पाउने व्यक्ति',
    'Add a tip for someone choosing a gift for a friend.',
    'साथीलाई उपहार छान्न सल्लाह थप्नुहोस्।',
  ],
  relatedListings: [
    'यही पसलका अरू सामान',
    'Show up to four other pieces from the same shop below a cup.',
    'कपको तल यही पसलका अरू चारवटासम्म सामान देखाउनुहोस्।',
  ],
  shopStories: [
    'निर्माताको परिचय',
    'See who made the pottery after browsing the pieces.',
    'सामान हेरेपछि भाँडा बनाउने व्यक्तिबारे पढ्नुहोस्।',
  ],
  mediaZoom: [
    'तस्बिर ठूलो बनाउने',
    'Enlarge a scarf photo to see the weave.',
    'बुनाइ हेर्न स्कार्फको तस्बिर ठूलो बनाउनुहोस्।',
  ],
  buyerCollections: [
    'सङ्ग्रह बनाउने',
    'Keep birthday ideas in a private list.',
    'जन्मदिनका उपहारको छुट्टै सूची बनाउनुहोस्।',
  ],
  shopReports: [
    'पसलबारे जानकारी दिने',
    'Tell staff if shop information looks wrong.',
    'पसलको विवरण गलत छ भने टोलीलाई बताउनुहोस्।',
  ],
  shopAnalytics: [
    'पसलको गतिविधि',
    'Check how much interest your shop received.',
    'आफ्नो पसलमा कति चासो देखाइयो हेर्नुहोस्।',
  ],
  cartLimits: [
    'कार्टको सीमा',
    'Allow up to five of each item at a time.',
    'एक पटकमा एउटा सामान पाँचवटासम्म किन्न दिनुहोस्।',
  ],
  ncmWeights: [
    'तौल अनुसार ढुवानी शुल्क',
    'Include one kilogram in the regular price.',
    'सामान्य शुल्कमा एक किलोसम्म समावेश गर्नुहोस्।',
  ],
  deliverySubsidy: [
    'ढुवानी छुट',
    'Pay up to Rs 100 towards delivery on eligible orders.',
    'योग्य अर्डरको ढुवानीमा बढीमा रु १०० छुट दिनुहोस्।',
  ],
  preparationCalendar: [
    'प्याक गर्ने सम्झना',
    'Remind a shop about an order before it is late.',
    'ढिलो हुनुअघि पसललाई अर्डरबारे सम्झाउनुहोस्।',
  ],
  packingPhotos: [
    'प्याक गरेको निजी तस्बिर',
    'Ask for a photo of a carefully wrapped bowl.',
    'सुरक्षित रूपमा बेरेको कचौराको तस्बिर माग्नुहोस्।',
  ],
  assistedPacking: [
    'प्याक गर्न सहयोग',
    'Invite staff to start packing one order.',
    'एउटा अर्डर प्याक गर्न कर्मचारीसँग सहयोग माग्नुहोस्।',
  ],
  bulkPreparation: [
    'धेरै अर्डर सुरु गर्ने',
    'Check two orders before starting both.',
    'दुवै सुरु गर्नुअघि दुई अर्डर जाँच्नुहोस्।',
  ],
  warehouseBilling: [
    'गोदामको बिल',
    'Choose zero to keep storage free.',
    'गोदाम निःशुल्क राख्न शून्य छान्नुहोस्।',
  ],
  bulkBooking: [
    'धेरै पिकअप बुक गर्ने',
    'Allow ten eligible parcels in one batch.',
    'एक पटकमा दस योग्य पार्सल बुक गर्न दिनुहोस्।',
  ],
  verifyListingFacts: [
    'सामानको विवरण जाँच्ने',
    'Check the proof for a cotton scarf.',
    'सुती स्कार्फको प्रमाण जाँच्नुहोस्।',
  ],
  upgradeReview: [
    'दर्ता भएको विक्रेता बन्ने तयारी',
    'A maker can see which papers are missing before asking to change how they sell.',
    'बिक्रीको तरिका फेर्नुअघि कुन कागज चाहिन्छ हेर्न सकिन्छ।',
  ],
  sizeGuideLibrary: [
    'नाप तालिका फेरि प्रयोग गर्ने',
    'Copy a shirt chart to a new shirt and check its sizes.',
    'नयाँ कमिजमा पहिलेको नाप तालिका राखेर जाँच्नुहोस्।',
  ],
  brandManagement: [
    'ब्रान्डका नाम मिलाउने',
    'Group two spellings of the same brand after checking both.',
    'एउटै ब्रान्डका दुई हिज्जे जाँचेर मिलाउनुहोस्।',
  ],
  brandFilters: [
    'ब्रान्डबाट छान्ने',
    'See only bags from one brand.',
    'एउटा ब्रान्डका झोला मात्र हेर्नुहोस्।',
  ],
  deliveryChanges: [
    'डेलिभरी विवरण सच्याउने',
    'A buyer who mistyped a house number can correct it before packing.',
    'सामान प्याक हुनुअघि घर नम्बर सच्याउन सकिन्छ।',
  ],
  reviewGallery: [
    'ग्राहकका तस्बिरहरू',
    'A shopper can compare photos of the same bag from several buyers.',
    'धेरै ग्राहकले राखेका एउटै झोलाका तस्बिर हेर्न सकिन्छ।',
  ],
  reviewHelpful: [
    'उपयोगी प्रतिक्रिया',
    'A shopper can thank a buyer for explaining the fit.',
    'नापबारे उपयोगी जानकारी दिएमा मत दिन सकिन्छ।',
  ],
  reviewEdits: [
    'प्रतिक्रिया सच्याउने',
    'A buyer can fix a spelling mistake after their review appears.',
    'प्रतिक्रिया देखिएपछि ग्राहकले हिज्जे सच्याउन सक्छन्।',
  ],
  reviewService: [
    'सेवा र डेलिभरीको मूल्याङ्कन',
    'A buyer can rate a scarf and its delivery separately.',
    'स्कार्फ र डेलिभरीलाई छुट्टाछुट्टै अङ्क दिन सकिन्छ।',
  ],
  splitCheckout: [
    'फरक ठेगानामा पठाउने',
    'Send a bag home and a gift to a friend. Check and pay for each order separately.',
    'झोला घर र उपहार साथीलाई पठाउँदा छुट्टाछुट्टै अर्डर जाँच्नुहोस्।',
  ],
  parcelCodes: [
    'पार्सलको कोड जाँच्ने',
    'Check a label before giving a box to the courier.',
    'कुरियरलाई बाकस दिनुअघि कोड जाँच्नुहोस्।',
  ],
  bulkPacking: [
    'एकै पटक धेरै पार्सल छाप्ने',
    'Print packing slips for five orders at once.',
    'पाँच अर्डरका सामान सूची एकै पटक छाप्नुहोस्।',
  ],
  parcelHandover: [
    'पार्सल बुझाएको रसिद',
    'Record the receipt number when the courier takes the parcel.',
    'कुरियरले पार्सल लिँदा रसिद नम्बर राख्नुहोस्।',
  ],
  reviewHandovers: [
    'काम हस्तान्तरण गर्ने',
    'A reviewer going off duty can leave the next step for a teammate.',
    'पालो सकिनुअघि सहकर्मीलाई बाँकी काम बताउन सकिन्छ।',
  ],
  seasonalGifts: [
    'उपहारका अवसर',
    'Show Dashain near the top when the festival is close.',
    'दसैँ नजिकिँदा सूचीको माथि दसैँ देखाउनुहोस्।',
  ],
  discoveryReports: [
    'उपहार खोजीको विवरण',
    'Check which occasions people use without seeing individual shoppers.',
    'ग्राहकको परिचय नदेखाई कुन अवसर खोजिन्छ हेर्नुहोस्।',
  ],
  productQuestions: [
    'सामानबारे सोध्ने',
    'Ask the shop if a bag fits a laptop.',
    'झोलामा ल्यापटप अट्छ कि भनेर पसललाई सोध्नुहोस्।',
  ],
  publicProductAnswers: [
    'स्वीकृत जवाफ देखाउने',
    'Let other buyers read a checked answer about the size of a bag.',
    'झोलाको नापबारे जाँचिएको जवाफ अरू ग्राहकले पढ्न सक्छन्।',
  ],
  productQuotes: [
    'मूल्य सोध्ने',
    'Ask how much ten matching bags might cost.',
    'दस वटा उस्तै झोलाको मूल्य सोध्नुहोस्।',
  ],
  shopFollowing: [
    'पसल पछ्याउने',
    'Save a pottery shop so you can find it again later.',
    'माटाका भाँडाको पसल पछि भेट्न सुरक्षित राख्नुहोस्।',
  ],
  shopAlerts: [
    'पछ्याएका पसलका नयाँ सामान',
    'See new bowls from a saved pottery shop.',
    'पछ्याएको पसलका नयाँ कचौरा हेर्नुहोस्।',
  ],
  shopSharing: [
    'पसलको लिङ्क बाँड्ने',
    'Show the shop code at a craft fair.',
    'हस्तकला मेलामा आफ्नो पसलको क्यूआर कोड देखाउनुहोस्।',
  ],
  reviewReminders: [
    'प्रतिक्रिया दिन सम्झाउने',
    'Wait a week before deciding whether to review a purchase.',
    'प्रतिक्रिया दिनुअघि एक हप्ता पर्खन सकिन्छ।',
  ],
  warehouseCustody: [
    'पार्सल राख्ने ठाउँ',
    'Record a parcel in shelf A and release it when it is time for pickup.',
    'पार्सल राखेको ठाउँ लेख्नुहोस्। कुरियर आउँदा पार्सल निकाल्नुहोस्।',
  ],
  listingHelp: [
    'सामानको विवरण लेख्न सहयोग माग्ने',
    'Ask the team for help describing a handmade bag.',
    'हातले बनाएको झोलाको विवरण लेख्न टोलीसँग सहयोग माग्नुहोस्।',
  ],
  listingTemplates: [
    'पहिलेको विवरणबाट सुरु गर्ने',
    'Use the description from a similar bowl and add the new bowl’s photos.',
    'उस्तै कचौराको विवरण लिएर नयाँ कचौराको तस्बिर राख्नुहोस्।',
  ],
  helpChoose: [
    'छान्न सघाउनुहोस्',
    'Find the lowest price among cups now available for up to Rs 1,500.',
    'रु १,५०० भित्र किन्न मिल्ने कपमध्ये सबैभन्दा कम मूल्य हेर्नुहोस्।',
  ],
  opening: [
    'पसल खोल्ने तरिका',
    'A maker can open after their first approved listing only if Super Admin chose automatic opening for that shop and all checks pass.',
    'सुपर एडमिनले पसल आफैँ खुल्ने बनाएको छ भने पहिलो सामान स्वीकृत भएपछि र सबै जाँच पूरा भएपछि पसल खुल्छ।',
  ],
  prices: [
    'मूल्य फेर्न अनुरोध',
    'A seller can ask to change the price of the blue bag while keeping other draft edits private.',
    'विक्रेताले मस्यौदाका अरू कुरा नदेखाई निलो झोलाको मूल्य फेर्न अनुरोध गर्न सक्छन्।',
  ],
  makerRequests: [
    'दर्ता भएको विक्रेता बन्ने अभ्यास',
    'A maker can try the steps with sample details. The real shop stays as it is.',
    'नमुना विवरण राखेर दर्ताका चरणहरू सिक्न सकिन्छ। वास्तविक पसलमा परिवर्तन हुँदैन।',
  ],
  upgradeAssistance: [
    'दर्ता अभ्यासमा सहयोग',
    'A maker can let one staff member help with the business name. The maker still agrees and submits.',
    'पसलको नाम लेख्न एक कर्मचारीको सहयोग लिन सकिन्छ। सहमति दिएर आवेदन पठाउने काम भने विक्रेताले नै गर्छन्।',
  ],
  gifts: [
    'उपहार खोज्ने सुविधा',
    'Choose quick amounts such as Rs 500 and Rs 1,500. A buyer can also type a different amount.',
    'रु ५०० र रु १,५०० जस्ता रकम छान्न दिनुहोस्। ग्राहकले अन्य रकम पनि लेख्न सक्छन्।',
  ],
  staffShortcuts: [
    'कर्मचारीको काममा फर्कने बाटो',
    'A staff member shopping with their own account can return to Today from the shop menu.',
    'आफ्नो खाताबाट किनमेल गरिरहेका कर्मचारी पसलको मेनुबाट आजको काममा फर्कन सक्छन्।',
  ],
  approvalCentre: [
    'स्वीकृति केन्द्र',
    'Use Today to find refunds waiting for a decision. Open each request to check it.',
    'आजको काममा रकम फिर्ता गर्न बाँकी अनुरोध हेर्नुहोस्। जाँच गर्न हरेक अनुरोध खोल्नुहोस्।',
  ],
  draftRemoval: [
    'मस्यौदा फिर्ता ल्याउने',
    'A seller who puts a draft aside can find it again in Older drafts, with the photos still there.',
    'छुट्याएर राखेको मस्यौदा तस्बिरसहित पुराना मस्यौदामा भेटिन्छ।',
  ],
  holidayMode: [
    'पसलको बिदा',
    'A seller going away can pause new orders and finish earlier orders. Only the seller can end the break.',
    'बिदामा जाँदा नयाँ अर्डर रोक्न र पुराना अर्डर पूरा गर्न सकिन्छ। बिदा विक्रेताले नै सक्नुपर्छ।',
  ],
  listingGuides: [
    'ब्रान्ड र नापको उदाहरण',
    'A maker selling an unbranded scarf can choose No brand and see how to enter measurements.',
    'ब्रान्ड नभएको मफलरका लागि ब्रान्ड छैन भनेर छान्न र नाप लेख्ने तरिका हेर्न सकिन्छ।',
  ],
  sizeFilters: [
    'साइजअनुसार खोज्ने',
    'A buyer can choose M to see items offered in that size.',
    'ग्राहकले एम साइज छानेर त्यस साइजका सामान हेर्न सक्छन्।',
  ],
  sizeChartImages: [
    'नापको तालिकाको तस्बिर',
    'A seller can add a photo showing the chest measurement for S, M and L.',
    'विक्रेताले एस, एम र एल साइजको छातीको नाप देखिने तालिकाको तस्बिर राख्न सक्छन्।',
  ],
  twoStepSetup: [
    'दुई चरणमा खाता खोल्ने सुरक्षा',
    'A seller can add a sign-in code. Pausing setup keeps existing codes in use.',
    'विक्रेताले खातामा पस्न थप कोड राख्न सक्छन्। नयाँ सुविधा रोक्दा पुराना कोड चलिरहन्छन्।',
  ],
  registrationWithdrawal: [
    'आवेदनमा पठाएको फाइल हटाउने सुविधा',
    'A seller can remove a wrong ID photo before verification without uploading another photo.',
    'विक्रेताले जाँच पूरा हुनुअघि गलत परिचयपत्रको फोटो हटाउन सक्छन्। अर्को फोटो तुरुन्तै राख्नुपर्दैन।',
  ],
  accountProtection: [
    'खाताको सुरक्षा',
    'Customers can go from My account to their sign-in settings.',
    'ग्राहकले मेरो खाताबाट खातामा पस्ने तरिका हेर्न सक्छन्।',
  ],
  orderFilters: [
    'अर्डर खोज्ने',
    'A customer can find orders sent in several parcels or payments that need a check.',
    'ग्राहकले धेरै पोका भएका अर्डर वा जाँच गर्नुपर्ने भुक्तानी खोज्न सक्छन्।',
  ],
  returnExtensions: [
    'सामान फिर्ता गर्न थप समय',
    'Give buyers ten days to ask for a return on new orders.',
    'नयाँ अर्डरमा सामान फिर्ता माग्न दस दिन दिनुहोस्।',
  ],
  orderChanges: [
    'प्याकिङ फेर्न अनुरोध',
    'Before pickup, a buyer can ask the shop to wrap two cups separately, at the same price.',
    'सामान लिन आउनुअघि ग्राहकले उही पैसामा दुई कप छुट्टाछुट्टै बेर्न अनुरोध गर्न सक्छन्।',
  ],
  reviewTags: [
    'छोटो प्रतिक्रिया',
    'A buyer can choose Looks like the photos or Looks different.',
    'ग्राहकले तस्बिर जस्तै छ वा फरक छ भनेर छान्न सक्छन्।',
  ],
  reviews: [
    'सामानको मूल्याङ्कन',
    'A buyer can rate an item after it arrives even if another parcel is still on the way.',
    'एउटा पोका बल्ल आउँदै छ भने पनि पाइसकेको सामानको मूल्याङ्कन गर्न सकिन्छ।',
  ],
  cartSelection: [
    'किन्ने सामान छान्ने',
    'A customer can pay for the cup now and leave the bag in the cart for later.',
    'ग्राहकले अहिले कप किन्न र झोला पछि किन्न कार्टमा राख्न सक्छन्।',
  ],
  orders: [
    'नयाँ अर्डर',
    'If deliveries stop, pause new orders. A buyer can still finish paying for an existing order.',
    'ढुवानी रोकिँदा नयाँ अर्डर रोक्नुहोस्। ग्राहकले पहिलेकै अर्डरको भुक्तानी गर्न सक्छन्।',
  ],
  productCompare: [
    'सामान तुलना गर्ने',
    'A buyer can look at three bags together and share the comparison link.',
    'ग्राहकले तीनवटा झोला सँगै हेरेर तुलना गर्न र लिङ्क पठाउन सक्छन्।',
  ],
  shopSearch: [
    'एउटै पसलमा खोज्ने',
    'A visitor can search for a bowl in one maker’s shop.',
    'ग्राहकले एउटै पसलमा कचौरा खोज्न सक्छन्।',
  ],
  invoicePrinting: [
    'पसलको बिल छाप्ने',
    'Choose A5 paper to print a smaller copy of the same shop invoice.',
    'पसलको उही बिल सानो कागजमा छाप्न A5 रोज्नुहोस्।',
  ],
  packingSlips: [
    'प्याकिङ सूची छाप्ने',
    'A seller can print the items to pack and check the number of pieces.',
    'विक्रेताले प्याक गर्ने सामानको सूची छापेर गन्ती मिलाउन सक्छन्।',
  ],
  conversionAssistance: [
    'पसल दर्ता गर्न कर्मचारीको सहयोग',
    'Invite staff to explain which business details to check before you submit.',
    'पठाउनुअघि व्यापारका कुन विवरण जाँच्ने भनेर बुझ्न कर्मचारीसँग सहयोग माग्नुहोस्।',
  ],
  conversionPayments: [
    'विक्रेता दर्ता शुल्कको भुक्तानी',
    'Match one bank receipt to the approved fee. Free requests need no receipt.',
    'स्वीकृत शुल्कसँग बैंकको एउटा रसिद मिलाउनुहोस्। निःशुल्क अनुरोधमा रसिद चाहिँदैन।',
  ],
  sellerConversion: [
    'दर्ता भएको पसल बनाउने',
    'The maker keeps the same listings when the verified business takes over.',
    'जाँच पूरा भएपछि पसलका पुराना सामान फेरि राख्नु पर्दैन।',
  ],
  proofMaintenance: [
    'पुराना कागजातको सुरक्षा',
    'Check that an older document can be recovered before choosing its protected copy.',
    'सुरक्षित प्रति छान्नुअघि पुरानो कागजात फेरि खोल्न सकिन्छ कि जाँच्नुहोस्।',
  ],
  orderAdjustments: [
    'प्याक गर्नुअघि सङ्ख्या बदल्ने',
    'The shop checks stock for three cups. The buyer sees the new total before agreeing.',
    'पसलले तीन कप छन् कि जाँच्छ। ग्राहकले मान्नुअघि नयाँ जम्मा रकम देख्छन्।',
  ],
  reviewRewards: [
    'समीक्षाको अङ्क',
    'One star and five stars earn the same points. A photo is optional.',
    'एक र पाँच तारा दुवैलाई उस्तै अङ्क मिल्छ। फोटो राख्नै पर्दैन।',
  ],
  customProduction: [
    'अर्डर अनुसार बनाउने',
    'A buyer checks the exact embroidery and price before the maker starts sewing.',
    'सिलाउनुअघि ग्राहकले बुट्टा र रकम जाँचेर मञ्जुरी दिन्छन्।',
  ],
  combinedShipping: [
    'सँगै पठाउने',
    'Two shops have sealed parcels for the same order at one site. Check both before pickup.',
    'एकै ठाउँमा भएको एउटै अर्डरका दुई पोका पठाउनुअघि दुवै जाँच्नुहोस्।',
  ],
  warehouseInventory: [
    'गोदामको मौज्दात',
    'Count the shop’s cups, check for damage and record which bin holds them.',
    'पसलका कप गनेर फुटेको छ कि जाँच्नुहोस् र कुन ठाउँमा राखेको हो लेख्नुहोस्।',
  ],
  packing: [
    'प्याकिङ जाँच',
    'For pottery, add a step to check that each cup has its own wrapping.',
    'माटोका भाँडा पठाउँदा हरेक कप छुट्टै बेरिएको छ कि छैन जाँच गर्ने चरण थप्नुहोस्।',
  ],
};
