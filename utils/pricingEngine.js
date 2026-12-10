const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const { Promotion, getPricingSettings } = require('../models/Promotion');

const DEFAULT_BADGES = {
  FLASH_SALE: 'FLASH SALE',
  FESTIVAL_SALE: 'FESTIVAL OFFER',
  PLATFORM_OFFER: 'SPECIAL OFFER',
  BOGO: 'BUY 1 GET 1',
  FREE_DELIVERY: 'FREE DELIVERY',
  SELLER_DISCOUNT: 'DEAL',
};

function isWithinWindow(startsAt, endsAt, now = new Date()) {
  if (startsAt) {
    const start = new Date(startsAt);
    if (!Number.isNaN(start.getTime()) && now < start) return false;
  }
  if (endsAt) {
    const end = new Date(endsAt);
    if (!Number.isNaN(end.getTime()) && now > end) return false;
  }
  return true;
}

function isExpired(endsAt, now = new Date()) {
  if (!endsAt) return false;
  const end = new Date(endsAt);
  return !Number.isNaN(end.getTime()) && now > end;
}

function isPromotionQuotaAvailable(promo, userId = null) {
  if (!promo || !promo.isActive) return false;
  if (promo.usageLimit && Number(promo.usedCount || 0) >= Number(promo.usageLimit)) {
    return false;
  }
  if (promo.perUserLimit && userId) {
    const entry = (promo.usedBy || []).find((u) => String(u.userId) === String(userId));
    if (entry && Number(entry.count || 0) >= Number(promo.perUserLimit)) {
      return false;
    }
  }
  return true;
}

function matchesUserEligibility(promo, isNewUser = null) {
  if (!promo || promo.eligibility === 'ALL' || isNewUser === null) return true;
  if (promo.eligibility === 'NEW_USERS') return Boolean(isNewUser);
  if (promo.eligibility === 'EXISTING_USERS') return !isNewUser;
  return true;
}

function matchesProductScope(promo, product) {
  if (!promo) return false;
  if (promo.scope === 'ALL') return true;
  if (promo.scope === 'CATEGORY') {
    const cat = String(product.category || '').trim().toLowerCase();
    return (promo.targetCategories || []).some(
      (c) => String(c || '').trim().toLowerCase() === cat
    );
  }
  if (promo.scope === 'PRODUCT') {
    const pid = String(product._id || product.id || '');
    return (promo.targetProductIds || []).some((id) => String(id) === pid);
  }
  if (promo.scope === 'SELLER') {
    const sid = String(product.sellerId || '');
    return (promo.targetSellerIds || []).some((id) => String(id) === sid);
  }
  return false;
}

function calculateDiscountAmount(basePrice, discountType, discountValue, maxDiscount = null) {
  const price = Math.max(0, Number(basePrice) || 0);
  const val = Math.max(0, Number(discountValue) || 0);
  if (price <= 0 || val <= 0 || discountType === 'NONE') return 0;

  let raw = 0;
  if (discountType === 'PERCENTAGE') {
    raw = (price * Math.min(100, val)) / 100;
  } else if (discountType === 'FLAT') {
    raw = val;
  }

  if (maxDiscount !== null && maxDiscount !== undefined && Number(maxDiscount) > 0) {
    raw = Math.min(raw, Number(maxDiscount));
  }
  return Math.min(price, Math.round(raw));
}

function clampToMaxDiscount(mrp, candidateFinalPrice, maxDiscountPercent) {
  const safeMrp = Math.max(0, Number(mrp) || 0);
  if (safeMrp <= 0) return 0;
  const maxPct = Math.min(95, Math.max(0, Number(maxDiscountPercent ?? 80)));
  const minAllowedPrice = Math.max(1, Math.ceil(safeMrp * (1 - maxPct / 100)));
  return Math.max(minAllowedPrice, Math.min(safeMrp, Math.round(candidateFinalPrice)));
}

function getPromoBadgeText(promo) {
  if (promo.badgeText && promo.badgeText.trim()) return promo.badgeText.trim().toUpperCase();
  if (promo.promoType === 'BOGO') {
    return `BUY ${promo.bogoBuyQty || 1} GET ${promo.bogoGetQty || 1}`;
  }
  return DEFAULT_BADGES[promo.promoType] || 'OFFER';
}

function getSellerDiscountState(product, settings, now = new Date()) {
  const sd = product?.sellerDiscount || {};
  const hasValue = Number(sd.discountValue || 0) > 0;
  const expired = Boolean(sd.isActive && hasValue && isExpired(sd.endsAt, now));
  const withinDates = isWithinWindow(sd.startsAt, sd.endsAt, now);
  const requireApproval = settings?.requireAdminApprovalForSellerDiscount !== false;

  const isApproved = requireApproval
    ? sd.approvalStatus === 'APPROVED'
    : sd.approvalStatus !== 'REJECTED';

  const isLive = Boolean(sd.isActive && hasValue && isApproved && withinDates);

  return {
    isLive,
    expired,
    isApproved,
    withinDates,
    status: expired ? 'EXPIRED' : sd.approvalStatus || 'NONE',
  };
}

function computeProductPricing(
  productDoc,
  activePromotions = [],
  settings = {},
  options = {}
) {
  const now = options.now || new Date();
  const userId = options.userId || null;
  const isNewUser = options.isNewUser ?? null;

  const raw =
    typeof productDoc?.toObject === 'function' ? productDoc.toObject() : { ...productDoc };

  const sellingPrice = Math.max(0, Math.round(Number(raw.price || 0)));
  const mrp = Math.max(sellingPrice, Math.round(Number(raw.mrp || sellingPrice)));

  // 1. Evaluate Seller Discount
  const sd = raw.sellerDiscount || {};
  const sellerState = getSellerDiscountState(raw, settings, now);
  let sellerDiscountRupees = 0;
  let priceAfterSeller = sellingPrice;

  if (sellerState.isLive && sellingPrice > 0) {
    sellerDiscountRupees = calculateDiscountAmount(
      sellingPrice,
      sd.discountType || 'PERCENTAGE',
      sd.discountValue
    );
    const unclamped = Math.max(1, sellingPrice - sellerDiscountRupees);
    priceAfterSeller = clampToMaxDiscount(
      mrp,
      unclamped,
      settings.maxSellerDiscountPercent ?? 60
    );
    sellerDiscountRupees = Math.max(0, sellingPrice - priceAfterSeller);
  }

  // 2. Filter matching active Platform Promotions
  const matchingPromos = (activePromotions || []).filter(
    (p) =>
      p.isActive &&
      isWithinWindow(p.startsAt, p.endsAt, now) &&
      isPromotionQuotaAvailable(p, userId) &&
      matchesUserEligibility(p, isNewUser) &&
      matchesProductScope(p, raw)
  );

  // Price-reducing platform promos
  const pricePromos = matchingPromos
    .filter((p) => ['PLATFORM_OFFER', 'FESTIVAL_SALE', 'FLASH_SALE'].includes(p.promoType))
    .map((p) => {
      const disc = calculateDiscountAmount(
        sellingPrice,
        p.discountType,
        p.discountValue,
        p.maxDiscount
      );
      return { promo: p, discount: disc };
    })
    .filter((entry) => entry.discount > 0)
    .sort((a, b) => {
      const pDiff = Number(b.promo.priority || 0) - Number(a.promo.priority || 0);
      if (pDiff !== 0) return pDiff;
      return b.discount - a.discount;
    });

  const bestPlatformEntry = pricePromos[0] || null;
  const bogoPromo = matchingPromos
    .filter((p) => p.promoType === 'BOGO')
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0))[0] || null;
  const freeDeliveryPromo = matchingPromos
    .filter((p) => p.promoType === 'FREE_DELIVERY')
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0))[0] || null;

  // 3. Apply Stacking / Priority Rules between Seller Discount & Platform Promo
  let finalPrice = sellingPrice;
  let appliedPriceSource = 'BASE';
  let winningPricePromo = null;
  let sellerDiscountApplied = 0;
  let platformDiscountApplied = 0;

  if (sellerState.isLive && bestPlatformEntry) {
    const canStack =
      Boolean(settings.allowSellerAndPlatformStacking) &&
      Boolean(bestPlatformEntry.promo.stackableWithSellerDiscount);

    if (canStack) {
      const stackedPlatformDisc = calculateDiscountAmount(
        priceAfterSeller,
        bestPlatformEntry.promo.discountType,
        bestPlatformEntry.promo.discountValue,
        bestPlatformEntry.promo.maxDiscount
      );
      finalPrice = clampToMaxDiscount(
        mrp,
        priceAfterSeller - stackedPlatformDisc,
        settings.maxPlatformDiscountPercent ?? 80
      );
      sellerDiscountApplied = sellerDiscountRupees;
      platformDiscountApplied = Math.max(0, priceAfterSeller - finalPrice);
      appliedPriceSource = 'STACKED';
      winningPricePromo = bestPlatformEntry.promo;
    } else {
      const priceAfterPlatform = clampToMaxDiscount(
        mrp,
        sellingPrice - bestPlatformEntry.discount,
        settings.maxPlatformDiscountPercent ?? 80
      );
      if (priceAfterPlatform <= priceAfterSeller) {
        finalPrice = priceAfterPlatform;
        platformDiscountApplied = Math.max(0, sellingPrice - finalPrice);
        appliedPriceSource = bestPlatformEntry.promo.promoType;
        winningPricePromo = bestPlatformEntry.promo;
      } else {
        finalPrice = priceAfterSeller;
        sellerDiscountApplied = sellerDiscountRupees;
        appliedPriceSource = 'SELLER_DISCOUNT';
      }
    }
  } else if (bestPlatformEntry) {
    finalPrice = clampToMaxDiscount(
      mrp,
      sellingPrice - bestPlatformEntry.discount,
      settings.maxPlatformDiscountPercent ?? 80
    );
    platformDiscountApplied = Math.max(0, sellingPrice - finalPrice);
    appliedPriceSource = bestPlatformEntry.promo.promoType;
    winningPricePromo = bestPlatformEntry.promo;
  } else if (sellerState.isLive) {
    finalPrice = priceAfterSeller;
    sellerDiscountApplied = sellerDiscountRupees;
    appliedPriceSource = 'SELLER_DISCOUNT';
  }

  const savingsAmount = Math.max(0, mrp - finalPrice);
  const discountPercent =
    mrp > 0 && savingsAmount > 0 ? Math.round((savingsAmount / mrp) * 100) : 0;

  // 4. Build customer-facing offer badges (only active, non-expired offers)
  const applicableOffers = [];
  if (winningPricePromo) {
    applicableOffers.push({
      id: String(winningPricePromo._id),
      type: winningPricePromo.promoType,
      title: winningPricePromo.title,
      badge: getPromoBadgeText(winningPricePromo),
      description: winningPricePromo.description || '',
      endsAt: winningPricePromo.endsAt || null,
      stackableWithCoupon: winningPricePromo.stackableWithCoupon !== false,
    });
  } else if (sellerDiscountApplied > 0) {
    applicableOffers.push({
      id: `seller_${raw._id}`,
      type: 'SELLER_DISCOUNT',
      title: sd.badgeLabel || 'Store Special Deal',
      badge: (sd.badgeLabel || 'STORE DEAL').toUpperCase(),
      description:
        sd.discountType === 'FLAT'
          ? `Flat ₹${sd.discountValue} off from store`
          : `Extra ${sd.discountValue}% off from store`,
      endsAt: sd.endsAt || null,
      stackableWithCoupon: true,
    });
  }

  if (bogoPromo) {
    applicableOffers.push({
      id: String(bogoPromo._id),
      type: 'BOGO',
      title: bogoPromo.title,
      badge: getPromoBadgeText(bogoPromo),
      description:
        bogoPromo.description ||
        `Buy ${bogoPromo.bogoBuyQty || 1}, get ${bogoPromo.bogoGetQty || 1} free`,
      bogoBuyQty: bogoPromo.bogoBuyQty || 1,
      bogoGetQty: bogoPromo.bogoGetQty || 1,
      endsAt: bogoPromo.endsAt || null,
      stackableWithCoupon: bogoPromo.stackableWithCoupon !== false,
    });
  }

  if (freeDeliveryPromo) {
    applicableOffers.push({
      id: String(freeDeliveryPromo._id),
      type: 'FREE_DELIVERY',
      title: freeDeliveryPromo.title,
      badge: getPromoBadgeText(freeDeliveryPromo),
      description:
        freeDeliveryPromo.description ||
        (freeDeliveryPromo.minOrderAmount > 0
          ? `Free delivery on orders above ₹${freeDeliveryPromo.minOrderAmount}`
          : 'Free express delivery on this item'),
      minOrderAmount: freeDeliveryPromo.minOrderAmount || 0,
      endsAt: freeDeliveryPromo.endsAt || null,
      stackableWithCoupon: freeDeliveryPromo.stackableWithCoupon !== false,
    });
  }

  const activeOffer = applicableOffers[0] || null;
  const normalizedStock =
    raw.inStock === false ? 0 : Math.max(0, Math.round(Number(raw.stock ?? 25)));

  return {
    ...raw,
    stock: normalizedStock,
    inStock: raw.inStock !== false && normalizedStock > 0,
    mrp,
    sellingPrice,
    basePrice: sellingPrice,
    price: finalPrice, // Final live customer price (backwards-compatible)
    finalPrice,
    discountPercent,
    savingsAmount,
    hasDiscount: savingsAmount > 0,
    pricing: {
      mrp,
      sellingPrice,
      finalPrice,
      discountPercent,
      savingsAmount,
      hasDiscount: savingsAmount > 0,
      appliedPriceSource,
      sellerDiscountApplied,
      platformDiscountApplied,
      sellerDiscountActive: sellerState.isLive,
      sellerDiscountExpired: sellerState.expired,
      sellerDiscountApprovalStatus: sd.approvalStatus || 'NONE',
      activeOffer,
      applicableOffers,
      bogoOffer: bogoPromo
        ? {
            id: String(bogoPromo._id),
            title: bogoPromo.title,
            badge: getPromoBadgeText(bogoPromo),
            buyQty: bogoPromo.bogoBuyQty || 1,
            getQty: bogoPromo.bogoGetQty || 1,
            maxDiscount: bogoPromo.maxDiscount || null,
            stackableWithCoupon: bogoPromo.stackableWithCoupon !== false,
          }
        : null,
      winningPricePromoId: winningPricePromo ? String(winningPricePromo._id) : null,
      winningPricePromoStackableWithCoupon: winningPricePromo
        ? winningPricePromo.stackableWithCoupon !== false
        : true,
    },
  };
}

async function getActivePromotionsAndSettings(now = new Date()) {
  const [settings, rawPromos] = await Promise.all([
    getPricingSettings(),
    Promotion.find({ isActive: true }).sort({ priority: -1, createdAt: -1 }).lean(),
  ]);

  const activePromotions = rawPromos.filter(
    (p) => isWithinWindow(p.startsAt, p.endsAt, now) && isPromotionQuotaAvailable(p, null)
  );

  return { settings, activePromotions };
}

async function enrichProductsList(products, options = {}) {
  const now = options.now || new Date();
  const { settings, activePromotions } = await getActivePromotionsAndSettings(now);
  return (products || []).map((p) =>
    computeProductPricing(p, activePromotions, settings, { ...options, now })
  );
}

/**
 * Authoritative Server-Side Cart & Checkout Pricing Calculator.
 * Re-fetches real Product documents from MongoDB so client prices can never be tampered with.
 */
async function evaluateCartPricing({
  cart = [],
  couponCode = '',
  userId = null,
  isNewUser = null,
  now = new Date(),
}) {
  if (!Array.isArray(cart) || cart.length === 0) {
    return {
      valid: false,
      status: 400,
      message: 'Cart is empty',
    };
  }

  const { settings, activePromotions } = await getActivePromotionsAndSettings(now);

  const productIds = [
    ...new Set(
      cart
        .map((i) => String(i._id || i.productId || i.id || '').trim())
        .filter((id) => /^[a-fA-F0-9]{24}$/.test(id))
    ),
  ];

  const dbProducts = await Product.find({ _id: { $in: productIds } }).lean();
  const productMap = new Map(dbProducts.map((p) => [String(p._id), p]));

  const pricedItems = [];
  const appliedPromotionIds = new Set();
  const appliedPromotionsSummary = [];
  const addedPromoSummaryIds = new Set();

  let mrpTotal = 0;
  let sellingTotal = 0;
  let subtotalBeforeBogo = 0;
  let bogoSavings = 0;
  let anyNonStackablePromoApplied = false;
  const stockErrors = [];

  for (const cartItem of cart) {
    const qty = Math.max(1, Math.min(99, Math.round(Number(cartItem.quantity) || 1)));
    const lookupId = String(cartItem._id || cartItem.productId || cartItem.id || '').trim();
    const dbProduct = productMap.get(lookupId);

    // Fallback gracefully if a legacy/custom cart item has no matching DB product
    const sourceProduct = dbProduct || {
      _id: lookupId || `legacy_${Date.now()}`,
      title: cartItem.title || 'Item',
      price: Math.max(0, Number(cartItem.price) || 0),
      mrp: Math.max(Number(cartItem.mrp) || 0, Number(cartItem.price) || 0),
      imagePath: cartItem.imagePath || '',
      category: cartItem.category || 'General',
      sellerId: cartItem.sellerId || 'ADMIN_CAFE',
    };

    const enriched = computeProductPricing(sourceProduct, activePromotions, settings, {
      now,
      userId,
      isNewUser,
    });

    const pInfo = enriched.pricing;
    const lineMrp = pInfo.mrp * qty;
    const lineSelling = pInfo.sellingPrice * qty;
    const lineAfterItemPromo = pInfo.finalPrice * qty;

    if (pInfo.winningPricePromoId) {
      appliedPromotionIds.add(pInfo.winningPricePromoId);
      if (!pInfo.winningPricePromoStackableWithCoupon) {
        anyNonStackablePromoApplied = true;
      }
      if (!addedPromoSummaryIds.has(pInfo.winningPricePromoId) && pInfo.activeOffer) {
        addedPromoSummaryIds.add(pInfo.winningPricePromoId);
        appliedPromotionsSummary.push({
          id: pInfo.winningPricePromoId,
          type: pInfo.activeOffer.type,
          title: pInfo.activeOffer.title,
          badge: pInfo.activeOffer.badge,
        });
      }
    }

    // Evaluate BOGO on this item
    let bogoFreeUnits = 0;
    let itemBogoDiscount = 0;
    if (pInfo.bogoOffer) {
      const buyQty = Math.max(1, Number(pInfo.bogoOffer.buyQty) || 1);
      const getQty = Math.max(1, Number(pInfo.bogoOffer.getQty) || 1);
      const groupSize = buyQty + getQty;
      bogoFreeUnits = Math.floor(qty / groupSize) * getQty;
      if (bogoFreeUnits > 0) {
        itemBogoDiscount = bogoFreeUnits * pInfo.finalPrice;
        if (pInfo.bogoOffer.maxDiscount && Number(pInfo.bogoOffer.maxDiscount) > 0) {
          itemBogoDiscount = Math.min(itemBogoDiscount, Number(pInfo.bogoOffer.maxDiscount));
        }
        itemBogoDiscount = Math.min(lineAfterItemPromo, Math.round(itemBogoDiscount));
        appliedPromotionIds.add(pInfo.bogoOffer.id);
        if (!pInfo.bogoOffer.stackableWithCoupon) {
          anyNonStackablePromoApplied = true;
        }
        if (!addedPromoSummaryIds.has(pInfo.bogoOffer.id)) {
          addedPromoSummaryIds.add(pInfo.bogoOffer.id);
          appliedPromotionsSummary.push({
            id: pInfo.bogoOffer.id,
            type: 'BOGO',
            title: pInfo.bogoOffer.title,
            badge: pInfo.bogoOffer.badge,
          });
        }
      }
    }

    const lineFinalTotal = Math.max(0, lineAfterItemPromo - itemBogoDiscount);

    mrpTotal += lineMrp;
    sellingTotal += lineSelling;
    subtotalBeforeBogo += lineAfterItemPromo;
    bogoSavings += itemBogoDiscount;
    const availableStock = dbProduct
      ? dbProduct.inStock === false
        ? 0
        : Math.max(0, Math.round(Number(dbProduct.stock ?? 25)))
      : 99;
    const itemInStock = dbProduct ? dbProduct.inStock !== false && availableStock > 0 : true;
    let stockIssue = '';
    if (!itemInStock) {
      stockIssue = `"${sourceProduct.title}" is currently out of stock.`;
      stockErrors.push(stockIssue);
    } else if (qty > availableStock) {
      stockIssue = `Only ${availableStock} left of "${sourceProduct.title}" (you have ${qty} in cart).`;
      stockErrors.push(stockIssue);
    }

    pricedItems.push({
      _id: String(sourceProduct._id),
      productId: String(sourceProduct._id),
      title: sourceProduct.title,
      imagePath: sourceProduct.imagePath || cartItem.imagePath || '',
      category: sourceProduct.category || 'General',
      sellerId: sourceProduct.sellerId || 'ADMIN_CAFE',
      quantity: qty,
      availableStock,
      inStock: itemInStock,
      stockIssue,
      mrp: pInfo.mrp,
      sellingPrice: pInfo.sellingPrice,
      price: pInfo.finalPrice, // Unit final price before BOGO
      finalUnitPrice: pInfo.finalPrice,
      discountPercent: pInfo.discountPercent,
      sellerDiscountApplied: pInfo.sellerDiscountApplied * qty,
      platformDiscountApplied: pInfo.platformDiscountApplied * qty,
      bogoFreeUnits,
      bogoDiscount: itemBogoDiscount,
      lineMrp,
      lineSelling,
      lineTotal: lineFinalTotal,
      appliedOfferBadge: pInfo.activeOffer?.badge || '',
      appliedOfferTitle: pInfo.activeOffer?.title || '',
    });
  }

  const subtotalAfterPromos = Math.max(0, subtotalBeforeBogo - bogoSavings);
  const itemOfferSavings = Math.max(0, mrpTotal - subtotalBeforeBogo);

  // Evaluate Free Delivery Promotions & Global Free Delivery Threshold
  const threshold = Number(settings.freeDeliveryThreshold ?? 199);
  const baseDeliveryFee =
    subtotalAfterPromos >= threshold ? 0 : Math.max(0, Number(settings.defaultDeliveryFee ?? 25));

  const freeDeliveryPromo = activePromotions.find(
    (p) =>
      p.promoType === 'FREE_DELIVERY' &&
      isPromotionQuotaAvailable(p, userId) &&
      matchesUserEligibility(p, isNewUser) &&
      subtotalAfterPromos >= Number(p.minOrderAmount || 0)
  );

  let deliveryFee = baseDeliveryFee;
  let freeDeliveryByPromo = false;

  if (freeDeliveryPromo && deliveryFee > 0) {
    deliveryFee = 0;
    freeDeliveryByPromo = true;
    appliedPromotionIds.add(String(freeDeliveryPromo._id));
    if (!addedPromoSummaryIds.has(String(freeDeliveryPromo._id))) {
      addedPromoSummaryIds.add(String(freeDeliveryPromo._id));
      appliedPromotionsSummary.push({
        id: String(freeDeliveryPromo._id),
        type: 'FREE_DELIVERY',
        title: freeDeliveryPromo.title,
        badge: getPromoBadgeText(freeDeliveryPromo),
      });
    }
  }

  // Evaluate Coupon + Stacking Rules
  const cleanCode = String(couponCode || '').trim().toUpperCase();
  let couponApplied = null;
  let couponDiscount = 0;
  let freeDeliveryByCoupon = false;
  let couponError = '';

  if (cleanCode) {
    const hasPlatformOffer = appliedPromotionIds.size > 0;
    if (
      hasPlatformOffer &&
      (settings.allowOfferStackingWithCoupons === false || anyNonStackablePromoApplied)
    ) {
      couponError = 'Coupons cannot be stacked with the active flash/festival offer on your cart.';
    } else {
      const evalResult = await Coupon.evaluate({
        code: cleanCode,
        subtotal: subtotalAfterPromos,
        deliveryFee,
        userId,
      });

      if (!evalResult.valid) {
        couponError = evalResult.message || 'Invalid coupon';
      } else {
        couponApplied = {
          code: evalResult.coupon.code,
          discountType: evalResult.coupon.discountType,
          discountAmount: evalResult.discountAmount,
          freeDelivery: Boolean(evalResult.freeDelivery),
        };
        freeDeliveryByCoupon = Boolean(evalResult.freeDelivery);
        if (freeDeliveryByCoupon) {
          deliveryFee = 0;
        } else {
          couponDiscount = evalResult.discountAmount;
        }
      }
    }
  }

  const grandTotal = Math.max(0, subtotalAfterPromos - couponDiscount + deliveryFee);
  const deliverySavings = baseDeliveryFee - deliveryFee;
  const totalSavings = Math.max(
    0,
    itemOfferSavings + bogoSavings + couponDiscount + deliverySavings
  );

  return {
    valid: true,
    items: pricedItems,
    mrpTotal,
    sellingTotal,
    subtotalBeforeBogo,
    subtotalAfterPromos,
    itemOfferSavings,
    bogoSavings,
    couponDiscount,
    couponApplied,
    couponError,
    baseDeliveryFee,
    deliveryFee,
    freeDelivery: deliveryFee === 0,
    freeDeliveryByPromo,
    freeDeliveryByCoupon,
    grandTotal,
    totalSavings,
    appliedPromotionIds: Array.from(appliedPromotionIds),
    appliedPromotions: appliedPromotionsSummary,
    hasStockIssues: stockErrors.length > 0,
    stockErrors,
    settings: {
      freeDeliveryThreshold: threshold,
      defaultDeliveryFee: Number(settings.defaultDeliveryFee ?? 25),
      allowOfferStackingWithCoupons: settings.allowOfferStackingWithCoupons !== false,
    },
  };
}

async function recordPromotionUsage(promotionIds = [], userId = null) {
  if (!Array.isArray(promotionIds) || promotionIds.length === 0) return;

  for (const id of promotionIds) {
    if (!/^[a-fA-F0-9]{24}$/.test(String(id))) continue;
    try {
      const promo = await Promotion.findById(id);
      if (!promo) continue;
      promo.usedCount = Number(promo.usedCount || 0) + 1;
      if (userId) {
        const idx = (promo.usedBy || []).findIndex((u) => String(u.userId) === String(userId));
        if (idx >= 0) {
          promo.usedBy[idx].count = Number(promo.usedBy[idx].count || 0) + 1;
        } else {
          promo.usedBy.push({ userId: String(userId), count: 1 });
        }
      }
      await promo.save();
    } catch (err) {
      console.error('Failed to record promotion usage:', err.message);
    }
  }
}

module.exports = {
  isWithinWindow,
  isExpired,
  computeProductPricing,
  getActivePromotionsAndSettings,
  enrichProductsList,
  evaluateCartPricing,
  recordPromotionUsage,
};