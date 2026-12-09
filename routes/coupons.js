const express = require('express');
const router = express.Router();
const Coupon = require('../models/Coupon');

// Helper: parse date inputs safely (date-only end dates stay valid until 23:59:59.999)
const parseStartDate = (val) => {
  if (!val) return null;
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(`${str}T00:00:00.000Z`);
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

const parseEndDate = (val) => {
  if (!val) return null;
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(`${str}T23:59:59.999Z`);
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
};

// 1. Get coupons
// - Admin/Seller: GET /api/coupons?all=true
// - Storefront:   GET /api/coupons?userId=<id>
router.get('/', async (req, res) => {
  try {
    const showAll = req.query.all === 'true';
    const userId = req.query.userId ? String(req.query.userId).trim() : null;
    const now = new Date();

    const filter = showAll
      ? {}
      : {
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

    const coupons = await Coupon.find(filter).sort({ createdAt: -1 }).lean();

    const formatted = coupons.map((c) => {
      const userRecord = userId
        ? (c.usedBy || []).find((u) => String(u.userId) === userId)
        : null;
      const userUses = userRecord ? userRecord.count : 0;
      const effectiveLimit = c.isSingleUse ? 1 : c.perUserLimit;
      const alreadyUsed = Boolean(effectiveLimit && userUses >= effectiveLimit);

      if (!showAll) {
        const { usedBy, ...safeCoupon } = c;
        return { ...safeCoupon, alreadyUsed, userUses };
      }

      return { ...c, alreadyUsed, userUses };
    });

    res.json(formatted);
  } catch (err) {
    console.error('Fetch coupons error:', err);
    res.status(500).json({ message: 'Failed to load coupons' });
  }
});

// 2. Create coupon (Admin / Seller)
router.post('/', async (req, res) => {
  try {
    const {
      code,
      description,
      discountType,
      discountValue,
      maxDiscount,
      minOrderAmount,
      startsAt,
      expiresAt,
      isSingleUse,
      perUserLimit,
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

    const parsedStart = parseStartDate(startsAt);
    const parsedEnd = parseEndDate(expiresAt);
    if (parsedStart && parsedEnd && parsedEnd <= parsedStart) {
      return res.status(400).json({ message: 'End date must be after start date' });
    }

    const minOrder = Math.max(0, Number(minOrderAmount) || 0);
    const maxDisc = maxDiscount ? Math.max(0, Number(maxDiscount)) : null;

    const autoDesc =
      type === 'FREE_DELIVERY'
        ? `Free Delivery${minOrder ? ` on ₹${minOrder}+` : ''}`
        : type === 'PERCENT'
        ? `${valueNum}% off${maxDisc ? ` up to ₹${maxDisc}` : ''}${minOrder ? ` on ₹${minOrder}+` : ''}`
        : `₹${valueNum} off${minOrder ? ` on ₹${minOrder}+` : ''}`;

    const coupon = await Coupon.create({
      code: cleanCode,
      description: description?.trim() || autoDesc,
      discountType: type,
      discountValue: valueNum,
      maxDiscount: maxDisc,
      minOrderAmount: minOrder,
      startsAt: parsedStart,
      expiresAt: parsedEnd,
      isSingleUse: Boolean(isSingleUse),
      perUserLimit: isSingleUse
        ? 1
        : perUserLimit
        ? Math.max(1, Number(perUserLimit))
        : null,
      usageLimit: usageLimit ? Math.max(1, Number(usageLimit)) : null,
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

// 3. Edit / update an existing coupon (Admin / Seller)
router.put('/:id', async (req, res) => {
  try {
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) return res.status(404).json({ message: 'Coupon not found' });

    const {
      code,
      description,
      discountType,
      discountValue,
      maxDiscount,
      minOrderAmount,
      startsAt,
      expiresAt,
      isSingleUse,
      perUserLimit,
      usageLimit,
      isActive,
    } = req.body;

    if (code !== undefined) {
      const cleaned = String(code).trim().toUpperCase().replace(/\s+/g, '');
      if (!cleaned) {
        return res.status(400).json({ message: 'Coupon code is required' });
      }
      coupon.code = cleaned;
    }

    if (description !== undefined) coupon.description = String(description).trim();

    if (discountType && ['FLAT', 'PERCENT', 'FREE_DELIVERY'].includes(discountType)) {
      coupon.discountType = discountType;
    }

    if (discountValue !== undefined || discountType !== undefined) {
      const nextVal =
        coupon.discountType === 'FREE_DELIVERY'
          ? 0
          : Math.max(0, Number(discountValue ?? coupon.discountValue) || 0);

      if (coupon.discountType !== 'FREE_DELIVERY' && nextVal <= 0) {
        return res.status(400).json({ message: 'Discount value must be greater than 0' });
      }
      if (coupon.discountType === 'PERCENT' && nextVal > 90) {
        return res.status(400).json({ message: 'Percentage discount cannot exceed 90%' });
      }
      coupon.discountValue = nextVal;
    }

    if (minOrderAmount !== undefined) {
      coupon.minOrderAmount = Math.max(0, Number(minOrderAmount) || 0);
    }

    if (maxDiscount !== undefined) {
      coupon.maxDiscount = maxDiscount ? Math.max(0, Number(maxDiscount)) : null;
    }

    if (startsAt !== undefined) coupon.startsAt = parseStartDate(startsAt);
    if (expiresAt !== undefined) coupon.expiresAt = parseEndDate(expiresAt);

    if (coupon.startsAt && coupon.expiresAt && coupon.expiresAt <= coupon.startsAt) {
      return res.status(400).json({ message: 'End date must be after start date' });
    }

    if (isSingleUse !== undefined) {
      coupon.isSingleUse = Boolean(isSingleUse);
      if (coupon.isSingleUse) coupon.perUserLimit = 1;
    }

    if (perUserLimit !== undefined && !coupon.isSingleUse) {
      coupon.perUserLimit = perUserLimit ? Math.max(1, Number(perUserLimit)) : null;
    }

    if (usageLimit !== undefined) {
      coupon.usageLimit = usageLimit ? Math.max(1, Number(usageLimit)) : null;
    }

    if (typeof isActive === 'boolean') coupon.isActive = isActive;

    await coupon.save();
    res.json(coupon);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Another coupon already uses this code' });
    }
    console.error('Update coupon error:', err);
    res.status(500).json({ message: 'Failed to update coupon' });
  }
});

// 4. Toggle active/paused status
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

// 5. Delete coupon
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

// 6. Real-time validation & automatic discount calculation
router.post('/validate', async (req, res) => {
  try {
    const { code, subtotal, deliveryFee, userId } = req.body;
    const result = await Coupon.evaluate({ code, subtotal, deliveryFee, userId });
    return res.status(result.status || 200).json(result);
  } catch (err) {
    console.error('Validate coupon error:', err);
    res.status(500).json({ valid: false, message: 'Could not validate coupon' });
  }
});

// 7. Auto-pick the best eligible coupon for the current cart
router.post('/best', async (req, res) => {
  try {
    const { subtotal = 0, deliveryFee = 0, userId = null } = req.body;
    const now = new Date();

    const activeCoupons = await Coupon.find({
      isActive: true,
      $and: [
        { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
        { $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }] },
      ],
    }).lean();

    let best = null;
    const evaluated = [];

    for (const c of activeCoupons) {
      const check = await Coupon.evaluate({
        code: c.code,
        subtotal,
        deliveryFee,
        userId,
      });

      evaluated.push({
        code: c.code,
        description: c.description,
        discountType: c.discountType,
        discountValue: c.discountValue,
        minOrderAmount: c.minOrderAmount,
        maxDiscount: c.maxDiscount,
        isSingleUse: c.isSingleUse,
        eligible: check.valid,
        discountAmount: check.valid ? check.discountAmount : 0,
        reason: check.message,
      });

      if (check.valid && (!best || check.discountAmount > best.discountAmount)) {
        best = check;
      }
    }

    res.json({ best, coupons: evaluated });
  } catch (err) {
    console.error('Best coupon error:', err);
    res.status(500).json({ message: 'Could not evaluate coupons' });
  }
});

module.exports = router;