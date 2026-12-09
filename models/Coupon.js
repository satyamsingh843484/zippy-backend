const mongoose = require('mongoose');

const couponUsageSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true },
    count: { type: Number, default: 1 },
    lastUsedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    description: {
      type: String,
      default: '',
      trim: true,
    },
    discountType: {
      type: String,
      enum: ['FLAT', 'PERCENT', 'FREE_DELIVERY'],
      default: 'FLAT',
    },
    discountValue: {
      type: Number,
      default: 0,
      min: 0,
    },
    minOrderAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxDiscount: {
      type: Number,
      default: null, // Optional cap (especially for PERCENT coupons)
    },
    startsAt: {
      type: Date,
      default: null, // Scheduled start date/time
    },
    expiresAt: {
      type: Date,
      default: null, // Scheduled end date/time
    },
    isSingleUse: {
      type: Boolean,
      default: false, // Prevents any user from using this coupon more than once
    },
    perUserLimit: {
      type: Number,
      default: null, // Optional custom per-user cap (ignored when isSingleUse is true -> 1)
    },
    usageLimit: {
      type: Number,
      default: null, // Optional global redemption cap across all users
    },
    usedCount: {
      type: Number,
      default: 0,
    },
    usedBy: {
      type: [couponUsageSchema],
      default: [],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

/**
 * Real-time validation + automatic discount calculation.
 * Works for every product/cart total and enforces dates, min cart, max discount, and single-use rules.
 */
couponSchema.statics.evaluate = async function ({
  code,
  subtotal = 0,
  deliveryFee = 0,
  userId = null,
}) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const safeSubtotal = Math.max(0, Number(subtotal) || 0);
  const safeDelivery = Math.max(0, Number(deliveryFee) || 0);
  const cleanUserId = userId ? String(userId).trim() : null;

  if (!cleanCode) {
    return { valid: false, status: 400, message: 'Please enter a coupon code' };
  }

  const coupon = await this.findOne({ code: cleanCode });
  if (!coupon) {
    return { valid: false, status: 404, message: 'Invalid coupon code' };
  }

  const now = new Date();

  if (!coupon.isActive) {
    return { valid: false, status: 400, message: 'This coupon is currently paused' };
  }

  if (coupon.startsAt && now < new Date(coupon.startsAt)) {
    const startLabel = new Date(coupon.startsAt).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    return {
      valid: false,
      status: 400,
      message: `${coupon.code} starts on ${startLabel}`,
    };
  }

  if (coupon.expiresAt && now > new Date(coupon.expiresAt)) {
    return { valid: false, status: 400, message: 'This coupon has expired' };
  }

  if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
    return {
      valid: false,
      status: 400,
      message: 'This coupon has reached its maximum usage limit',
    };
  }

  // Enforce single-use or per-user limit
  const effectiveUserLimit = coupon.isSingleUse ? 1 : coupon.perUserLimit;
  if (effectiveUserLimit && effectiveUserLimit > 0) {
    if (!cleanUserId) {
      return {
        valid: false,
        status: 401,
        message: 'Please log in to apply this single-use coupon',
      };
    }

    const userRecord = (coupon.usedBy || []).find(
      (u) => String(u.userId) === cleanUserId
    );
    const userUses = userRecord ? userRecord.count : 0;

    if (userUses >= effectiveUserLimit) {
      return {
        valid: false,
        status: 400,
        message: coupon.isSingleUse
          ? `You have already used ${coupon.code} (single-use coupon)`
          : `You have reached the usage limit (${effectiveUserLimit}x) for ${coupon.code}`,
      };
    }
  }

  // Minimum cart value check
  if (safeSubtotal < (coupon.minOrderAmount || 0)) {
    const needed = Math.ceil(coupon.minOrderAmount - safeSubtotal);
    return {
      valid: false,
      status: 400,
      message: `Add ₹${needed} more to use ${coupon.code} (Min order ₹${coupon.minOrderAmount})`,
    };
  }

  // Automatic discount calculation with maxDiscount & subtotal cap
  let discountAmount = 0;
  let freeDelivery = false;

  if (coupon.discountType === 'FLAT') {
    const rawFlat = Math.round(coupon.discountValue || 0);
    const cappedFlat =
      coupon.maxDiscount && coupon.maxDiscount > 0
        ? Math.min(rawFlat, coupon.maxDiscount)
        : rawFlat;
    discountAmount = Math.min(safeSubtotal, cappedFlat);
  } else if (coupon.discountType === 'PERCENT') {
    const rawPct = Math.round((safeSubtotal * (coupon.discountValue || 0)) / 100);
    const cappedPct =
      coupon.maxDiscount && coupon.maxDiscount > 0
        ? Math.min(rawPct, coupon.maxDiscount)
        : rawPct;
    discountAmount = Math.min(safeSubtotal, cappedPct);
  } else if (coupon.discountType === 'FREE_DELIVERY') {
    freeDelivery = true;
    discountAmount = safeDelivery;
  }

  const finalDeliveryFee = freeDelivery ? 0 : safeDelivery;
  const finalTotal = Math.max(
    0,
    safeSubtotal - (freeDelivery ? 0 : discountAmount) + finalDeliveryFee
  );

  return {
    valid: true,
    status: 200,
    coupon: {
      _id: coupon._id,
      code: coupon.code,
      description: coupon.description,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      minOrderAmount: coupon.minOrderAmount,
      maxDiscount: coupon.maxDiscount,
      startsAt: coupon.startsAt,
      expiresAt: coupon.expiresAt,
      isSingleUse: coupon.isSingleUse,
    },
    discountAmount,
    freeDelivery,
    finalDeliveryFee,
    finalTotal,
    message: freeDelivery
      ? `Free delivery unlocked with ${coupon.code}!`
      : `Saved ₹${discountAmount} with ${coupon.code}!`,
  };
};

/**
 * Atomic server-side redemption called when an order is placed.
 * Prevents double-click / concurrent reuse of single-use or limited coupons.
 */
couponSchema.statics.redeem = async function ({ code, userId = null }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const cleanUserId = userId ? String(userId).trim() : null;
  const now = new Date();

  const coupon = await this.findOne({ code: cleanCode });
  if (!coupon) return { redeemed: false, message: 'Invalid coupon code' };

  const baseFilter = {
    _id: coupon._id,
    isActive: true,
    $and: [
      { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }] },
      {
        $or: [
          { usageLimit: null },
          { $expr: { $lt: ['$usedCount', '$usageLimit'] } },
        ],
      },
    ],
  };

  const effectiveUserLimit = coupon.isSingleUse ? 1 : coupon.perUserLimit;

  // Case 1: Single-use coupon (strict atomic guard: userId must NOT exist in usedBy)
  if (effectiveUserLimit === 1) {
    if (!cleanUserId) {
      return { redeemed: false, message: 'Login required for single-use coupon' };
    }

    const updated = await this.findOneAndUpdate(
      {
        ...baseFilter,
        'usedBy.userId': { $ne: cleanUserId },
      },
      {
        $inc: { usedCount: 1 },
        $push: { usedBy: { userId: cleanUserId, count: 1, lastUsedAt: now } },
      },
      { new: true }
    );

    if (!updated) {
      return {
        redeemed: false,
        message: 'Coupon already used, expired, or usage limit reached',
      };
    }
    return { redeemed: true, coupon: updated };
  }

  // Case 2: Multi-use coupon with a logged-in user
  if (cleanUserId) {
    // Try incrementing an existing user entry (respecting perUserLimit if set)
    const existingFilter = {
      ...baseFilter,
      usedBy: {
        $elemMatch: effectiveUserLimit
          ? { userId: cleanUserId, count: { $lt: effectiveUserLimit } }
          : { userId: cleanUserId },
      },
    };

    const incExisting = await this.findOneAndUpdate(
      existingFilter,
      {
        $inc: { usedCount: 1, 'usedBy.$.count': 1 },
        $set: { 'usedBy.$.lastUsedAt': now },
      },
      { new: true }
    );

    if (incExisting) return { redeemed: true, coupon: incExisting };

    // Otherwise insert first usage record for this user
    const pushNew = await this.findOneAndUpdate(
      {
        ...baseFilter,
        'usedBy.userId': { $ne: cleanUserId },
      },
      {
        $inc: { usedCount: 1 },
        $push: { usedBy: { userId: cleanUserId, count: 1, lastUsedAt: now } },
      },
      { new: true }
    );

    if (!pushNew) {
      return {
        redeemed: false,
        message: 'Coupon usage limit reached or expired',
      };
    }
    return { redeemed: true, coupon: pushNew };
  }

  // Case 3: Guest order on a non-single-use coupon
  const guestUpdated = await this.findOneAndUpdate(
    baseFilter,
    { $inc: { usedCount: 1 } },
    { new: true }
  );

  if (!guestUpdated) {
    return { redeemed: false, message: 'Coupon expired or usage limit reached' };
  }
  return { redeemed: true, coupon: guestUpdated };
};

module.exports = mongoose.models.Coupon || mongoose.model('Coupon', couponSchema);