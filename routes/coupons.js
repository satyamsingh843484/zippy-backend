const express = require('express');
const router = express.Router();
const Coupon = require('../models/Coupon');

// 1. Get coupons (active only for storefront, or ?all=true for Seller Dashboard)
router.get('/', async (req, res) => {
  try {
    const showAll = req.query.all === 'true';
    const now = new Date();

    const filter = showAll
      ? {}
      : {
          isActive: true,
          $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
        };

    const coupons = await Coupon.find(filter).sort({ createdAt: -1 });
    res.json(coupons);
  } catch (err) {
    console.error('Fetch coupons error:', err);
    res.status(500).json({ message: 'Failed to load coupons' });
  }
});

// 2. Create a new coupon (Seller / Admin)
router.post('/', async (req, res) => {
  try {
    const {
      code,
      description,
      discountType,
      discountValue,
      maxDiscount,
      minOrderAmount,
      expiresAt,
      usageLimit,
    } = req.body;

    if (!code || !code.trim()) {
      return res.status(400).json({ message: 'Coupon code is required' });
    }

    const cleanCode = code.trim().toUpperCase().replace(/\s+/g, '');
    const type = ['FLAT', 'PERCENT', 'FREE_DELIVERY'].includes(discountType)
      ? discountType
      : 'FLAT';

    const valueNum = type === 'FREE_DELIVERY' ? 0 : Number(discountValue) || 0;
    if (type !== 'FREE_DELIVERY' && valueNum <= 0) {
      return res.status(400).json({ message: 'Discount value must be greater than 0' });
    }
    if (type === 'PERCENT' && valueNum > 90) {
      return res.status(400).json({ message: 'Percentage discount cannot exceed 90%' });
    }

    const coupon = await Coupon.create({
      code: cleanCode,
      description:
        description?.trim() ||
        (type === 'FREE_DELIVERY'
          ? 'Free Delivery'
          : type === 'PERCENT'
          ? `${valueNum}% off${minOrderAmount ? ` on ₹${minOrderAmount}+` : ''}`
          : `₹${valueNum} off${minOrderAmount ? ` on ₹${minOrderAmount}+` : ''}`),
      discountType: type,
      discountValue: valueNum,
      maxDiscount: maxDiscount ? Number(maxDiscount) : null,
      minOrderAmount: Number(minOrderAmount) || 0,
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      usageLimit: usageLimit ? Number(usageLimit) : null,
      isActive: true,
    });

    res.status(201).json(coupon);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'A coupon with this code already exists' });
    }
    console.error('Create coupon error:', err);
    res.status(500).json({ message: 'Failed to create coupon' });
  }
});

// 3. Toggle coupon active/inactive (Seller / Admin)
router.patch('/:id/toggle', async (req, res) => {
  try {
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) return res.status(404).json({ message: 'Coupon not found' });

    coupon.isActive =
      typeof req.body?.isActive === 'boolean' ? req.body.isActive : !coupon.isActive;
    await coupon.save();

    res.json(coupon);
  } catch (err) {
    console.error('Toggle coupon error:', err);
    res.status(500).json({ message: 'Failed to update coupon' });
  }
});

// 4. Delete a coupon (Seller / Admin)
router.delete('/:id', async (req, res) => {
  try {
    const deleted = await Coupon.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Coupon not found' });
    res.json({ success: true, id: req.params.id });
  } catch (err) {
    console.error('Delete coupon error:', err);
    res.status(500).json({ message: 'Failed to delete coupon' });
  }
});

// 5. Validate & calculate coupon discount server-side (CartDrawer)
router.post('/validate', async (req, res) => {
  try {
    const rawCode = String(req.body?.code || '').trim().toUpperCase();
    const subtotal = Math.max(0, Number(req.body?.subtotal) || 0);
    const deliveryFee = Math.max(0, Number(req.body?.deliveryFee) || 0);

    if (!rawCode) {
      return res.status(400).json({ valid: false, message: 'Please enter a coupon code' });
    }

    const coupon = await Coupon.findOne({ code: rawCode });
    if (!coupon) {
      return res.status(404).json({ valid: false, message: 'Invalid coupon code' });
    }

    if (!coupon.isActive) {
      return res.status(400).json({ valid: false, message: 'This coupon is currently inactive' });
    }

    if (coupon.expiresAt && new Date(coupon.expiresAt) < new Date()) {
      return res.status(400).json({ valid: false, message: 'This coupon has expired' });
    }

    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
      return res.status(400).json({ valid: false, message: 'Coupon usage limit reached' });
    }

    if (subtotal < (coupon.minOrderAmount || 0)) {
      const needed = Math.ceil(coupon.minOrderAmount - subtotal);
      return res.status(400).json({
        valid: false,
        message: `Add ₹${needed} more to use ${coupon.code} (Min order ₹${coupon.minOrderAmount})`,
      });
    }

    let discountAmount = 0;
    let freeDelivery = false;

    if (coupon.discountType === 'FLAT') {
      discountAmount = Math.min(subtotal, Math.round(coupon.discountValue));
    } else if (coupon.discountType === 'PERCENT') {
      const rawPct = Math.round((subtotal * coupon.discountValue) / 100);
      discountAmount =
        coupon.maxDiscount && coupon.maxDiscount > 0
          ? Math.min(rawPct, coupon.maxDiscount, subtotal)
          : Math.min(rawPct, subtotal);
    } else if (coupon.discountType === 'FREE_DELIVERY') {
      freeDelivery = true;
      discountAmount = deliveryFee;
    }

    const finalDeliveryFee = freeDelivery ? 0 : deliveryFee;
    const finalTotal = Math.max(
      0,
      subtotal - (freeDelivery ? 0 : discountAmount) + finalDeliveryFee
    );

    res.json({
      valid: true,
      coupon: {
        _id: coupon._id,
        code: coupon.code,
        description: coupon.description,
        discountType: coupon.discountType,
        discountValue: coupon.discountValue,
        minOrderAmount: coupon.minOrderAmount,
        maxDiscount: coupon.maxDiscount,
      },
      discountAmount,
      freeDelivery,
      finalDeliveryFee,
      finalTotal,
      message: freeDelivery
        ? `Free delivery unlocked with ${coupon.code}!`
        : `Saved ₹${discountAmount} with ${coupon.code}!`,
    });
  } catch (err) {
    console.error('Validate coupon error:', err);
    res.status(500).json({ valid: false, message: 'Could not validate coupon' });
  }
});

module.exports = router;