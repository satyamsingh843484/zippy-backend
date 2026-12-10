const mongoose = require('mongoose');

const promoUsageSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true },
    count: { type: Number, default: 1, min: 1 },
  },
  { _id: false }
);

const promotionSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    badgeText: { type: String, default: '', trim: true },
    description: { type: String, default: '', trim: true },
    promoType: {
      type: String,
      enum: ['PLATFORM_OFFER', 'FESTIVAL_SALE', 'FLASH_SALE', 'BOGO', 'FREE_DELIVERY'],
      required: true,
      default: 'PLATFORM_OFFER',
    },
    discountType: {
      type: String,
      enum: ['PERCENTAGE', 'FLAT', 'NONE'],
      default: 'PERCENTAGE',
    },
    discountValue: { type: Number, default: 0, min: 0 },
    maxDiscount: { type: Number, default: null, min: 0 },

    // BOGO configuration (e.g., Buy 1 Get 1 Free)
    bogoBuyQty: { type: Number, default: 1, min: 1 },
    bogoGetQty: { type: Number, default: 1, min: 1 },

    // Targeting scope
    scope: {
      type: String,
      enum: ['ALL', 'CATEGORY', 'PRODUCT', 'SELLER'],
      default: 'ALL',
    },
    targetCategories: { type: [String], default: [] },
    targetProductIds: { type: [String], default: [] },
    targetSellerIds: { type: [String], default: [] },

    // Eligibility & Rules
    minOrderAmount: { type: Number, default: 0, min: 0 },
    eligibility: {
      type: String,
      enum: ['ALL', 'NEW_USERS', 'EXISTING_USERS'],
      default: 'ALL',
    },
    priority: { type: Number, default: 10 }, // Higher number = higher priority
    stackableWithSellerDiscount: { type: Boolean, default: false },
    stackableWithCoupon: { type: Boolean, default: true },

    // Scheduling & Limits
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    usageLimit: { type: Number, default: null, min: 1 },
    perUserLimit: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    usedBy: { type: [promoUsageSchema], default: [] },

    isActive: { type: Boolean, default: true },
    createdBy: { type: String, default: 'ADMIN' },
  },
  { timestamps: true }
);

const pricingSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'GLOBAL', unique: true },
    maxSellerDiscountPercent: { type: Number, default: 60, min: 0, max: 95 },
    maxPlatformDiscountPercent: { type: Number, default: 80, min: 0, max: 95 },
    requireAdminApprovalForSellerDiscount: { type: Boolean, default: true },
    allowSellerAndPlatformStacking: { type: Boolean, default: false },
    allowOfferStackingWithCoupons: { type: Boolean, default: true },
    defaultDeliveryFee: { type: Number, default: 25, min: 0 },
    freeDeliveryThreshold: { type: Number, default: 199, min: 0 },
  },
  { timestamps: true }
);

const Promotion =
  mongoose.models.Promotion || mongoose.model('Promotion', promotionSchema);

const PricingSettings =
  mongoose.models.PricingSettings ||
  mongoose.model('PricingSettings', pricingSettingsSchema);

async function getPricingSettings() {
  let settings = await PricingSettings.findOne({ key: 'GLOBAL' }).lean();
  if (!settings) {
    const created = await PricingSettings.create({ key: 'GLOBAL' });
    settings = created.toObject();
  }
  return settings;
}

module.exports = { Promotion, PricingSettings, getPricingSettings };