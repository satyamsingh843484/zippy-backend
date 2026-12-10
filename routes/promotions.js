const express = require('express');
const router = express.Router();
const Product = require('../models/Product');
const Order = require('../models/Order');
const Coupon = require('../models/Coupon');
const { Promotion, PricingSettings, getPricingSettings } = require('../models/Promotion');
const {
  isWithinWindow,
  isExpired,
  computeProductPricing,
  getActivePromotionsAndSettings,
  evaluateCartPricing,
} = require('../utils/pricingEngine');

const parseOptionalDate = (val) => {
  if (val === null || val === undefined || String(val).trim() === '') return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? 'INVALID' : d;
};

const parseStringArray = (val) => {
  if (Array.isArray(val)) {
    return val.map((v) => String(v || '').trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
};

function getPromotionRuntimeState(promo, now = new Date()) {
  if (!promo.isActive) return 'PAUSED';
  if (isExpired(promo.endsAt, now)) return 'EXPIRED';
  if (promo.startsAt && new Date(promo.startsAt) > now) return 'SCHEDULED';
  if (promo.usageLimit && Number(promo.usedCount || 0) >= Number(promo.usageLimit)) {
    return 'LIMIT_REACHED';
  }
  return 'ACTIVE';
}

// 1. CUSTOMER: Get all currently live, non-expired promotions + active coupons + delivery settings
router.get('/active', async (req, res) => {
  try {
    const now = new Date();
    const [{ settings, activePromotions }, rawCoupons] = await Promise.all([
      getActivePromotionsAndSettings(now),
      Coupon.find({ isActive: true }).sort({ createdAt: -1 }).lean(),
    ]);

    const activeCoupons = rawCoupons.filter((c) => {
      if (!isWithinWindow(c.startsAt, c.expiresAt, now)) return false;
      if (c.usageLimit && Number(c.usedCount || 0) >= Number(c.usageLimit)) return false;
      return true;
    });

    res.status(200).json({
      promotions: activePromotions,
      coupons: activeCoupons,
      settings: {
        freeDeliveryThreshold: settings.freeDeliveryThreshold,
        defaultDeliveryFee: settings.defaultDeliveryFee,
        allowOfferStackingWithCoupons: settings.allowOfferStackingWithCoupons,
      },
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to load active promotions', error: error.message });
  }
});

// 2. CUSTOMER / CART: Server-side authoritative cart & checkout pricing preview
router.post('/preview-cart', async (req, res) => {
  try {
    const { cart = [], couponCode = '', userId = '' } = req.body;
    const cleanUserId = String(userId || '').trim() || null;

    let isNewUser = null;
    if (cleanUserId) {
      const priorOrder = await Order.exists({
        customerId: cleanUserId,
        status: { $ne: 'CANCELLED' },
      });
      isNewUser = !priorOrder;
    }

    const result = await evaluateCartPricing({
      cart,
      couponCode,
      userId: cleanUserId,
      isNewUser,
    });

    if (!result.valid) {
      return res.status(result.status || 400).json({ message: result.message });
    }

    res.status(200).json(result);
  } catch (error) {
    console.error('Cart preview error:', error);
    res.status(500).json({ message: 'Failed to calculate cart pricing', error: error.message });
  }
});

// 3. ADMIN: List all promotions with live status
router.get('/all', async (req, res) => {
  try {
    const now = new Date();
    const promos = await Promotion.find().sort({ priority: -1, createdAt: -1 }).lean();
    const withStatus = promos.map((p) => ({
      ...p,
      runtimeStatus: getPromotionRuntimeState(p, now),
    }));
    res.status(200).json(withStatus);
  } catch (error) {
    res.status(500).json({ message: 'Failed to fetch promotions', error: error.message });
  }
});

// 4. ADMIN: Create a new Platform Offer / Festival Sale / Flash Sale / BOGO / Free Delivery
router.post('/', async (req, res) => {
  try {
    const settings = await getPricingSettings();
    const title = String(req.body.title || '').trim();
    if (!title) {
      return res.status(400).json({ message: 'Offer title is required.' });
    }

    const promoType = String(req.body.promoType || 'PLATFORM_OFFER').trim().toUpperCase();
    const validTypes = ['PLATFORM_OFFER', 'FESTIVAL_SALE', 'FLASH_SALE', 'BOGO', 'FREE_DELIVERY'];
    if (!validTypes.includes(promoType)) {
      return res.status(400).json({ message: 'Invalid promotion type.' });
    }

    const isPriceDiscountType = ['PLATFORM_OFFER', 'FESTIVAL_SALE', 'FLASH_SALE'].includes(promoType);
    const discountType = isPriceDiscountType
      ? String(req.body.discountType || 'PERCENTAGE').trim().toUpperCase() === 'FLAT'
        ? 'FLAT'
        : 'PERCENTAGE'
      : 'NONE';

    const discountValue = isPriceDiscountType ? Number(req.body.discountValue || 0) : 0;
    if (isPriceDiscountType && (!Number.isFinite(discountValue) || discountValue <= 0)) {
      return res.status(400).json({ message: 'Discount value must be greater than 0.' });
    }
    if (
      discountType === 'PERCENTAGE' &&
      discountValue > Number(settings.maxPlatformDiscountPercent ?? 80)
    ) {
      return res.status(400).json({
        message: `Discount exceeds global max platform discount cap (${settings.maxPlatformDiscountPercent}%).`,
      });
    }

    const startsAt = parseOptionalDate(req.body.startsAt);
    const endsAt = parseOptionalDate(req.body.endsAt);
    if (startsAt === 'INVALID' || endsAt === 'INVALID') {
      return res.status(400).json({ message: 'Invalid start or end date.' });
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return res.status(400).json({ message: 'End date must be after start date.' });
    }

    const scope = String(req.body.scope || 'ALL').trim().toUpperCase();
    const promo = await Promotion.create({
      title,
      badgeText: String(req.body.badgeText || '').trim().slice(0, 32),
      description: String(req.body.description || '').trim(),
      promoType,
      discountType,
      discountValue: Math.max(0, Math.round(discountValue)),
      maxDiscount:
        req.body.maxDiscount !== undefined &&
        req.body.maxDiscount !== null &&
        String(req.body.maxDiscount).trim() !== ''
          ? Math.max(0, Number(req.body.maxDiscount))
          : null,
      bogoBuyQty: Math.max(1, Math.round(Number(req.body.bogoBuyQty || 1))),
      bogoGetQty: Math.max(1, Math.round(Number(req.body.bogoGetQty || 1))),
      scope: ['ALL', 'CATEGORY', 'PRODUCT', 'SELLER'].includes(scope) ? scope : 'ALL',
      targetCategories: parseStringArray(req.body.targetCategories),
      targetProductIds: parseStringArray(req.body.targetProductIds),
      targetSellerIds: parseStringArray(req.body.targetSellerIds),
      minOrderAmount: Math.max(0, Number(req.body.minOrderAmount || 0)),
      eligibility: ['ALL', 'NEW_USERS', 'EXISTING_USERS'].includes(req.body.eligibility)
        ? req.body.eligibility
        : 'ALL',
      priority: Number.isFinite(Number(req.body.priority)) ? Number(req.body.priority) : 10,
      stackableWithSellerDiscount: Boolean(req.body.stackableWithSellerDiscount),
      stackableWithCoupon: req.body.stackableWithCoupon !== false,
      startsAt,
      endsAt,
      usageLimit:
        req.body.usageLimit !== undefined &&
        req.body.usageLimit !== null &&
        String(req.body.usageLimit).trim() !== ''
          ? Math.max(1, Math.round(Number(req.body.usageLimit)))
          : null,
      perUserLimit:
        req.body.perUserLimit !== undefined &&
        req.body.perUserLimit !== null &&
        String(req.body.perUserLimit).trim() !== ''
          ? Math.max(1, Math.round(Number(req.body.perUserLimit)))
          : null,
      isActive: req.body.isActive !== false,
    });

    res.status(201).json({
      ...promo.toObject(),
      runtimeStatus: getPromotionRuntimeState(promo),
    });
  } catch (error) {
    console.error('Create promotion error:', error);
    res.status(500).json({ message: 'Failed to create promotion', error: error.message });
  }
});

// 5. ADMIN: Edit a Promotion
router.put('/:id', async (req, res) => {
  try {
    const promo = await Promotion.findById(req.params.id);
    if (!promo) {
      return res.status(404).json({ message: 'Promotion not found' });
    }

    const settings = await getPricingSettings();
    const startsAt =
      req.body.startsAt !== undefined ? parseOptionalDate(req.body.startsAt) : promo.startsAt;
    const endsAt =
      req.body.endsAt !== undefined ? parseOptionalDate(req.body.endsAt) : promo.endsAt;

    if (startsAt === 'INVALID' || endsAt === 'INVALID') {
      return res.status(400).json({ message: 'Invalid start or end date.' });
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return res.status(400).json({ message: 'End date must be after start date.' });
    }

    const promoType = req.body.promoType
      ? String(req.body.promoType).trim().toUpperCase()
      : promo.promoType;
    const isPriceDiscountType = ['PLATFORM_OFFER', 'FESTIVAL_SALE', 'FLASH_SALE'].includes(promoType);
    const discountType = isPriceDiscountType
      ? String(req.body.discountType || promo.discountType || 'PERCENTAGE').toUpperCase() === 'FLAT'
        ? 'FLAT'
        : 'PERCENTAGE'
      : 'NONE';
    const discountValue = isPriceDiscountType
      ? Number(req.body.discountValue ?? promo.discountValue ?? 0)
      : 0;

    if (
      discountType === 'PERCENTAGE' &&
      discountValue > Number(settings.maxPlatformDiscountPercent ?? 80)
    ) {
      return res.status(400).json({
        message: `Discount exceeds global max platform discount cap (${settings.maxPlatformDiscountPercent}%).`,
      });
    }

    promo.title = req.body.title ? String(req.body.title).trim() : promo.title;
    promo.badgeText =
      req.body.badgeText !== undefined ? String(req.body.badgeText).trim().slice(0, 32) : promo.badgeText;
    promo.description =
      req.body.description !== undefined ? String(req.body.description).trim() : promo.description;
    promo.promoType = promoType;
    promo.discountType = discountType;
    promo.discountValue = Math.max(0, Math.round(discountValue));
    promo.maxDiscount =
      req.body.maxDiscount !== undefined
        ? String(req.body.maxDiscount).trim() === ''
          ? null
          : Math.max(0, Number(req.body.maxDiscount))
        : promo.maxDiscount;
    promo.bogoBuyQty =
      req.body.bogoBuyQty !== undefined ? Math.max(1, Math.round(Number(req.body.bogoBuyQty))) : promo.bogoBuyQty;
    promo.bogoGetQty =
      req.body.bogoGetQty !== undefined ? Math.max(1, Math.round(Number(req.body.bogoGetQty))) : promo.bogoGetQty;
    promo.scope = req.body.scope ? String(req.body.scope).trim().toUpperCase() : promo.scope;
    if (req.body.targetCategories !== undefined) {
      promo.targetCategories = parseStringArray(req.body.targetCategories);
    }
    if (req.body.targetProductIds !== undefined) {
      promo.targetProductIds = parseStringArray(req.body.targetProductIds);
    }
    if (req.body.targetSellerIds !== undefined) {
      promo.targetSellerIds = parseStringArray(req.body.targetSellerIds);
    }
    if (req.body.minOrderAmount !== undefined) {
      promo.minOrderAmount = Math.max(0, Number(req.body.minOrderAmount || 0));
    }
    if (req.body.eligibility) promo.eligibility = req.body.eligibility;
    if (req.body.priority !== undefined) promo.priority = Number(req.body.priority || 10);
    if (req.body.stackableWithSellerDiscount !== undefined) {
      promo.stackableWithSellerDiscount = Boolean(req.body.stackableWithSellerDiscount);
    }
    if (req.body.stackableWithCoupon !== undefined) {
      promo.stackableWithCoupon = Boolean(req.body.stackableWithCoupon);
    }
    promo.startsAt = startsAt;
    promo.endsAt = endsAt;
    if (req.body.usageLimit !== undefined) {
      promo.usageLimit =
        String(req.body.usageLimit).trim() === '' ? null : Math.max(1, Math.round(Number(req.body.usageLimit)));
    }
    if (req.body.perUserLimit !== undefined) {
      promo.perUserLimit =
        String(req.body.perUserLimit).trim() === '' ? null : Math.max(1, Math.round(Number(req.body.perUserLimit)));
    }
    if (req.body.isActive !== undefined) promo.isActive = Boolean(req.body.isActive);

    await promo.save();

    res.status(200).json({
      ...promo.toObject(),
      runtimeStatus: getPromotionRuntimeState(promo),
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to update promotion', error: error.message });
  }
});

// 6. ADMIN: Toggle Promotion Active/Paused
router.patch('/:id/toggle', async (req, res) => {
  try {
    const promo = await Promotion.findById(req.params.id);
    if (!promo) return res.status(404).json({ message: 'Promotion not found' });

    promo.isActive =
      typeof req.body?.isActive === 'boolean' ? req.body.isActive : !promo.isActive;
    await promo.save();

    res.status(200).json({
      ...promo.toObject(),
      runtimeStatus: getPromotionRuntimeState(promo),
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to toggle promotion', error: error.message });
  }
});

// 7. ADMIN: Delete Promotion
router.delete('/:id', async (req, res) => {
  try {
    const deleted = await Promotion.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Promotion not found' });
    res.status(200).json({ message: 'Promotion deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Failed to delete promotion', error: error.message });
  }
});

// 8. ADMIN: Seller Discount Approval Queue (PENDING / APPROVED / REJECTED / ALL)
router.get('/seller-discounts', async (req, res) => {
  try {
    const statusFilter = String(req.query.status || 'ALL').trim().toUpperCase();
    const query = {
      'sellerDiscount.discountValue': { $gt: 0 },
    };
    if (['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)) {
      query['sellerDiscount.approvalStatus'] = statusFilter;
    }

    const [products, { settings, activePromotions }] = await Promise.all([
      Product.find(query).sort({ 'sellerDiscount.updatedAt': -1, updatedAt: -1 }).lean(),
      getActivePromotionsAndSettings(),
    ]);

    const enriched = products.map((p) =>
      computeProductPricing(p, activePromotions, settings)
    );

    res.status(200).json(enriched);
  } catch (error) {
    res.status(500).json({ message: 'Failed to load seller discounts', error: error.message });
  }
});

// 9. ADMIN: Approve or Reject a Seller Discount
router.patch('/seller-discounts/:productId/review', async (req, res) => {
  try {
    const { action, rejectionReason = '', reviewedBy = 'ADMIN' } = req.body;
    const cleanAction = String(action || '').trim().toUpperCase();

    if (!['APPROVE', 'REJECT'].includes(cleanAction)) {
      return res.status(400).json({ message: 'Action must be APPROVE or REJECT.' });
    }

    const product = await Product.findById(req.params.productId);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    if (!product.sellerDiscount || Number(product.sellerDiscount.discountValue || 0) <= 0) {
      return res.status(400).json({ message: 'This product has no seller discount to review.' });
    }

    product.sellerDiscount.approvalStatus = cleanAction === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    product.sellerDiscount.rejectionReason =
      cleanAction === 'REJECT' ? String(rejectionReason || 'Rejected by Admin').trim() : '';
    product.sellerDiscount.reviewedBy = String(reviewedBy || 'ADMIN');
    product.sellerDiscount.reviewedAt = new Date();
    if (cleanAction === 'REJECT') {
      product.sellerDiscount.isActive = false;
    }

    await product.save();

    const { settings, activePromotions } = await getActivePromotionsAndSettings();
    const enriched = computeProductPricing(product, activePromotions, settings);

    res.status(200).json({
      message:
        cleanAction === 'APPROVE'
          ? 'Seller discount approved & live!'
          : 'Seller discount rejected.',
      product: enriched,
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to review seller discount', error: error.message });
  }
});

// 10. ADMIN: Get & Update Global Discount Caps and Stacking Rules
router.get('/settings', async (req, res) => {
  try {
    const settings = await getPricingSettings();
    res.status(200).json(settings);
  } catch (error) {
    res.status(500).json({ message: 'Failed to load pricing settings', error: error.message });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const updates = {};
    if (req.body.maxSellerDiscountPercent !== undefined) {
      updates.maxSellerDiscountPercent = Math.min(
        95,
        Math.max(0, Number(req.body.maxSellerDiscountPercent))
      );
    }
    if (req.body.maxPlatformDiscountPercent !== undefined) {
      updates.maxPlatformDiscountPercent = Math.min(
        95,
        Math.max(0, Number(req.body.maxPlatformDiscountPercent))
      );
    }
    if (req.body.requireAdminApprovalForSellerDiscount !== undefined) {
      updates.requireAdminApprovalForSellerDiscount = Boolean(
        req.body.requireAdminApprovalForSellerDiscount
      );
    }
    if (req.body.allowSellerAndPlatformStacking !== undefined) {
      updates.allowSellerAndPlatformStacking = Boolean(
        req.body.allowSellerAndPlatformStacking
      );
    }
    if (req.body.allowOfferStackingWithCoupons !== undefined) {
      updates.allowOfferStackingWithCoupons = Boolean(
        req.body.allowOfferStackingWithCoupons
      );
    }
    if (req.body.defaultDeliveryFee !== undefined) {
      updates.defaultDeliveryFee = Math.max(0, Number(req.body.defaultDeliveryFee));
    }
    if (req.body.freeDeliveryThreshold !== undefined) {
      updates.freeDeliveryThreshold = Math.max(0, Number(req.body.freeDeliveryThreshold));
    }

    const updated = await PricingSettings.findOneAndUpdate(
      { key: 'GLOBAL' },
      { $set: updates },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    res.status(200).json({ message: 'Pricing settings updated!', settings: updated });
  } catch (error) {
    res.status(500).json({ message: 'Failed to update pricing settings', error: error.message });
  }
});

module.exports = router;