const express = require('express');
const router = express.Router();
const multer = require('multer');
const Product = require('../models/Product');
const { getPricingSettings } = require('../models/Promotion');
const {
  enrichProductsList,
  getActivePromotionsAndSettings,
  computeProductPricing,
} = require('../utils/pricingEngine');

// CLOUDINARY SETUP
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME || 'duhokqw0j',
  api_key: process.env.CLOUDINARY_API_KEY || '736999584845369',
  api_secret: process.env.CLOUDINARY_API_SECRET || 'rVgkQtDvgghhadMoQNoxuiw4bUI',
});

const storage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: 'zippy_products',
    allowedFormats: ['jpg', 'jpeg', 'png', 'webp'],
  },
});
const upload = multer({ storage });

// Helpers for safely parsing multipart/form-data & JSON inputs
const parseBool = (val) => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return val.trim().toLowerCase() === 'true';
  return false;
};

const parseOptionalDate = (val) => {
  if (val === null || val === undefined || String(val).trim() === '') return null;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? 'INVALID' : d;
};

function assertCanManageProduct(product, req) {
  const actorRole = String(req.body?.actorRole || req.headers['x-user-role'] || '').toLowerCase();
  if (actorRole === 'admin') return { allowed: true };

  const ownerId = String(product.sellerId || '').trim().toLowerCase();
  if (!ownerId) return { allowed: true };

  const candidates = [
    req.body?.actorSellerId,
    req.body?.actorUserId,
    req.body?.actorEmail,
    req.headers['x-seller-id'],
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  if (candidates.length > 0 && !candidates.includes(ownerId)) {
    return {
      allowed: false,
      message: 'Unauthorized: You can only modify pricing for your own products.',
    };
  }

  return { allowed: true };
}

function buildValidatedSellerDiscount({ body, mrp, sellingPrice, settings, isAdmin }) {
  const isActive = parseBool(body.discountActive ?? body.isActive);
  const discountType =
    String(body.discountType || 'PERCENTAGE').trim().toUpperCase() === 'FLAT'
      ? 'FLAT'
      : 'PERCENTAGE';

  const rawDiscountVal = Number(body.discountValue ?? 0);
  const rawDiscountedPrice =
    body.discountedPrice !== undefined &&
    body.discountedPrice !== null &&
    String(body.discountedPrice).trim() !== ''
      ? Number(body.discountedPrice)
      : null;

  if (!isActive && (!rawDiscountVal || rawDiscountVal <= 0) && rawDiscountedPrice === null) {
    return {
      valid: true,
      sellerDiscount: {
        isActive: false,
        discountType: 'PERCENTAGE',
        discountValue: 0,
        discountedPrice: null,
        badgeLabel: '',
        startsAt: null,
        endsAt: null,
        approvalStatus: 'NONE',
        rejectionReason: '',
        updatedAt: new Date(),
      },
    };
  }

  let discountValue = Number.isFinite(rawDiscountVal) ? rawDiscountVal : 0;
  let discountedPrice = sellingPrice;

  // Support entering either discountValue OR target discountedPrice
  if (
    discountValue <= 0 &&
    rawDiscountedPrice !== null &&
    Number.isFinite(rawDiscountedPrice) &&
    rawDiscountedPrice > 0 &&
    rawDiscountedPrice < sellingPrice
  ) {
    if (discountType === 'FLAT') {
      discountValue = Math.round(sellingPrice - rawDiscountedPrice);
    } else {
      discountValue = Math.round(((sellingPrice - rawDiscountedPrice) / sellingPrice) * 100);
    }
  }

  if (!Number.isFinite(discountValue) || discountValue <= 0) {
    return { valid: false, message: 'Discount value must be greater than 0.' };
  }

  if (discountType === 'PERCENTAGE') {
    if (discountValue >= 100) {
      return { valid: false, message: 'Discount percentage must be less than 100%.' };
    }
    discountedPrice = Math.round(sellingPrice - (sellingPrice * discountValue) / 100);
  } else {
    if (discountValue >= sellingPrice) {
      return {
        valid: false,
        message: 'Flat discount must be less than the selling price.',
      };
    }
    discountedPrice = Math.round(sellingPrice - discountValue);
  }

  if (discountedPrice < 1) {
    return { valid: false, message: 'Discounted price must be at least ₹1.' };
  }

  const maxCap = Number(settings?.maxSellerDiscountPercent ?? 60);
  const effectivePctOnMrp =
    mrp > 0 ? Math.round(((mrp - discountedPrice) / mrp) * 100) : 0;

  if (!isAdmin && effectivePctOnMrp > maxCap) {
    return {
      valid: false,
      message: `Total discount (${effectivePctOnMrp}% off MRP) exceeds the platform seller cap of ${maxCap}%.`,
    };
  }

  const startsAt = parseOptionalDate(body.discountStartsAt ?? body.startsAt);
  const endsAt = parseOptionalDate(body.discountEndsAt ?? body.endsAt);

  if (startsAt === 'INVALID' || endsAt === 'INVALID') {
    return { valid: false, message: 'Invalid discount start or end date.' };
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    return { valid: false, message: 'Discount end date must be after the start date.' };
  }

  const requireApproval = settings?.requireAdminApprovalForSellerDiscount !== false;
  const approvalStatus = !isActive
    ? 'NONE'
    : isAdmin || !requireApproval
    ? 'APPROVED'
    : 'PENDING';

  return {
    valid: true,
    sellerDiscount: {
      isActive,
      discountType,
      discountValue: Math.round(discountValue),
      discountedPrice,
      badgeLabel: String(body.discountBadge || body.badgeLabel || '').trim().slice(0, 28),
      startsAt,
      endsAt,
      approvalStatus,
      rejectionReason: '',
      reviewedBy: isAdmin ? 'ADMIN' : '',
      reviewedAt: isAdmin ? new Date() : null,
      updatedAt: new Date(),
    },
  };
}

// API 1: Upload New Product (For Seller Dashboard — supports MRP, Selling Price & Optional Scheduled Discount)
router.post('/upload', upload.single('file'), async (req, res) => {
  try {
    const { title, price, mrp, category, sellerId, stock } = req.body;
    if (!req.file?.path) {
      return res.status(400).json({ message: 'Product image is required.' });
    }

    const sellingPrice = Math.round(Number(price));
    const parsedMrp =
      mrp !== undefined && mrp !== null && String(mrp).trim() !== ''
        ? Math.round(Number(mrp))
        : sellingPrice;

    if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) {
      return res.status(400).json({ message: 'Selling price must be greater than ₹0.' });
    }
    if (!Number.isFinite(parsedMrp) || parsedMrp < sellingPrice) {
      return res.status(400).json({ message: 'MRP cannot be lower than the selling price.' });
    }

    const settings = await getPricingSettings();
    const isAdmin =
      String(req.body?.actorRole || '').trim().toLowerCase() === 'admin';

    let sellerDiscount = undefined;
    if (
      req.body.discountActive !== undefined ||
      req.body.discountValue !== undefined ||
      req.body.discountedPrice !== undefined
    ) {
      const check = buildValidatedSellerDiscount({
        body: req.body,
        mrp: parsedMrp,
        sellingPrice,
        settings,
        isAdmin,
      });
      if (!check.valid) {
        return res.status(400).json({ message: check.message });
      }
      sellerDiscount = check.sellerDiscount;
    }

    const newProduct = new Product({
      title: String(title || '').trim(),
      mrp: parsedMrp,
      price: sellingPrice,
      category: String(category || '').trim(),
      imagePath: req.file.path,
      sellerId,
      stock:
        stock !== undefined && String(stock).trim() !== '' && Number.isFinite(Number(stock))
          ? Math.max(0, Math.round(Number(stock)))
          : 25,
      inStock:
        stock !== undefined && String(stock).trim() !== '' && Number.isFinite(Number(stock))
          ? Math.max(0, Math.round(Number(stock))) > 0
          : true,
      ...(sellerDiscount ? { sellerDiscount } : {}),
    });

    await newProduct.save();

    const { activePromotions } = await getActivePromotionsAndSettings();
    const enriched = computeProductPricing(newProduct, activePromotions, settings);

    res.status(201).json({ message: 'Item added successfully!', product: enriched });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

// API 2: Get All Products (Returns real server-computed MRP, finalPrice, discountPercent & active offers)
router.get('/all', async (req, res) => {
  try {
    const products = await Product.find().sort({ createdAt: -1 }).lean();
    const enriched = await enrichProductsList(products);
    res.status(200).json(enriched);
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

// Toggle product In Stock / Out of Stock
router.patch('/:id/toggle-stock', async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const nextInStock =
      typeof req.body?.inStock === 'boolean' ? req.body.inStock : !product.inStock;

    product.inStock = nextInStock;
    if (typeof req.body?.stock === 'number' && Number.isFinite(req.body.stock)) {
      const safeStock = Math.max(0, Math.round(req.body.stock));
      product.stock = safeStock;
      product.inStock = safeStock > 0 ? nextInStock : false;
    } else if (nextInStock && Number(product.stock ?? 0) <= 0) {
      product.stock = 10;
    }

    await product.save();
    const { settings, activePromotions } = await getActivePromotionsAndSettings();
    res.json(computeProductPricing(product, activePromotions, settings));
  } catch (err) {
    console.error('Toggle stock error:', err);
    res.status(500).json({ message: 'Failed to update stock status' });
  }
});

// API 3: Live Search API (Enriched with real pricing)
router.get('/search', async (req, res) => {
  try {
    const query = req.query.q;
    if (!query) return res.status(200).json([]);

    const products = await Product.find({
      title: { $regex: query, $options: 'i' },
    })
      .limit(5)
      .lean();

    const enriched = await enrichProductsList(products);
    res.status(200).json(enriched);
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

// API 4: Delete Product (For Partner Dashboard)
router.delete('/delete/:id', async (req, res) => {
  try {
    const productId = req.params.id;
    const deletedProduct = await Product.findByIdAndDelete(productId);

    if (!deletedProduct) {
      return res.status(404).json({ message: 'Product not found!' });
    }

    res.status(200).json({ message: 'Product deleted successfully!' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error deleting product', error: error.message });
  }
});

// API 5: Edit / Update Product (Supports MRP, Selling Price & Scheduled Seller Discount)
router.put('/edit/:id', upload.single('file'), async (req, res) => {
  try {
    const productId = req.params.id;
    const { title, price, mrp, category, stock } = req.body;

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ message: 'Product not found!' });
    }

    const perm = assertCanManageProduct(product, req);
    if (!perm.allowed) {
      return res.status(403).json({ message: perm.message });
    }

    const nextSellingPrice =
      price !== undefined && String(price).trim() !== ''
        ? Math.round(Number(price))
        : product.price;
    const nextMrp =
      mrp !== undefined && String(mrp).trim() !== ''
        ? Math.round(Number(mrp))
        : Math.max(Number(product.mrp || nextSellingPrice), nextSellingPrice);

    if (!Number.isFinite(nextSellingPrice) || nextSellingPrice <= 0) {
      return res.status(400).json({ message: 'Selling price must be greater than ₹0.' });
    }
    if (!Number.isFinite(nextMrp) || nextMrp < nextSellingPrice) {
      return res.status(400).json({ message: 'MRP cannot be lower than the selling price.' });
    }

    const settings = await getPricingSettings();

    if (
      req.body.discountActive !== undefined ||
      req.body.discountValue !== undefined ||
      req.body.discountedPrice !== undefined
    ) {
      const check = buildValidatedSellerDiscount({
        body: req.body,
        mrp: nextMrp,
        sellingPrice: nextSellingPrice,
        settings,
        isAdmin: perm.isAdmin,
      });
      if (!check.valid) {
        return res.status(400).json({ message: check.message });
      }
      product.sellerDiscount = check.sellerDiscount;
    }

    product.title = title ? String(title).trim() : product.title;
    product.mrp = nextMrp;
    product.price = nextSellingPrice;
    product.category = category ? String(category).trim() : product.category;

    if (stock !== undefined && String(stock).trim() !== '' && Number.isFinite(Number(stock))) {
      const nextStock = Math.max(0, Math.round(Number(stock)));
      product.stock = nextStock;
      product.inStock = nextStock > 0;
    }

    if (req.file) {
      product.imagePath = req.file.path;
    }

    await product.save();

    const { activePromotions } = await getActivePromotionsAndSettings();
    const enriched = computeProductPricing(product, activePromotions, settings);

    res.status(200).json({ message: 'Product updated successfully!', product: enriched });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Error updating product', error: error.message });
  }
});

// API 6: Create, Edit or Schedule Seller Discount on a Product
router.put('/:id/discount', async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const perm = assertCanManageProduct(product, req);
    if (!perm.allowed) {
      return res.status(403).json({ message: perm.message });
    }

    const nextSellingPrice =
      req.body.price !== undefined && String(req.body.price).trim() !== ''
        ? Math.round(Number(req.body.price))
        : product.price;
    const nextMrp =
      req.body.mrp !== undefined && String(req.body.mrp).trim() !== ''
        ? Math.round(Number(req.body.mrp))
        : Math.max(Number(product.mrp || nextSellingPrice), nextSellingPrice);

    if (!Number.isFinite(nextSellingPrice) || nextSellingPrice <= 0) {
      return res.status(400).json({ message: 'Selling price must be greater than ₹0.' });
    }
    if (!Number.isFinite(nextMrp) || nextMrp < nextSellingPrice) {
      return res.status(400).json({ message: 'MRP cannot be lower than selling price.' });
    }

    const settings = await getPricingSettings();
    const check = buildValidatedSellerDiscount({
      body: { ...req.body, isActive: req.body.isActive ?? true },
      mrp: nextMrp,
      sellingPrice: nextSellingPrice,
      settings,
      isAdmin: perm.isAdmin,
    });

    if (!check.valid) {
      return res.status(400).json({ message: check.message });
    }

    product.mrp = nextMrp;
    product.price = nextSellingPrice;
    product.sellerDiscount = check.sellerDiscount;
    await product.save();

    const { activePromotions } = await getActivePromotionsAndSettings();
    const enriched = computeProductPricing(product, activePromotions, settings);

    res.status(200).json({
      message:
        check.sellerDiscount.approvalStatus === 'PENDING'
          ? 'Discount saved & submitted for Admin approval!'
          : check.sellerDiscount.isActive
          ? 'Discount is now active!'
          : 'Discount saved.',
      product: enriched,
    });
  } catch (error) {
    console.error('Seller discount error:', error);
    res.status(500).json({ message: 'Failed to update discount', error: error.message });
  }
});

// API 7: Deactivate Seller Discount Instantly
router.patch('/:id/discount/deactivate', async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const perm = assertCanManageProduct(product, req);
    if (!perm.allowed) {
      return res.status(403).json({ message: perm.message });
    }

    product.sellerDiscount = {
      ...(product.sellerDiscount?.toObject ? product.sellerDiscount.toObject() : product.sellerDiscount || {}),
      isActive: false,
      updatedAt: new Date(),
    };
    await product.save();

    const { settings, activePromotions } = await getActivePromotionsAndSettings();
    res.status(200).json({
      message: 'Seller discount deactivated.',
      product: computeProductPricing(product, activePromotions, settings),
    });
  } catch (error) {
    console.error('Deactivate discount error:', error);
    res.status(500).json({ message: 'Failed to deactivate discount', error: error.message });
  }
});
// API 8: Atomic Quick Restock (+N units or set exact stock for Seller Dashboard)
router.patch('/:id/restock', async (req, res) => {
  try {
    const existing = await Product.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const perm = assertCanManageProduct(existing, req);
    if (!perm.allowed) {
      return res.status(403).json({ message: perm.message });
    }

    const hasExactStock =
      req.body?.stock !== undefined &&
      String(req.body.stock).trim() !== '' &&
      Number.isFinite(Number(req.body.stock));

    let updated;
    if (hasExactStock) {
      const nextStock = Math.max(0, Math.round(Number(req.body.stock)));
      updated = await Product.findByIdAndUpdate(
        req.params.id,
        { $set: { stock: nextStock, inStock: nextStock > 0 } },
        { new: true }
      );
    } else {
      const addQty = Math.max(1, Math.min(1000, Math.round(Number(req.body?.addQty ?? 10))));
      const baseStock =
        existing.inStock === false ? 0 : Math.max(0, Math.round(Number(existing.stock ?? 0)));
      const nextStock = baseStock + addQty;
      updated = await Product.findByIdAndUpdate(
        req.params.id,
        { $set: { stock: nextStock, inStock: true } },
        { new: true }
      );
    }

    const { settings, activePromotions } = await getActivePromotionsAndSettings();
    res.status(200).json({
      message: `Stock updated to ${updated.stock} units!`,
      product: computeProductPricing(updated, activePromotions, settings),
    });
  } catch (error) {
    console.error('Restock error:', error);
    res.status(500).json({ message: 'Failed to restock product', error: error.message });
  }
});

module.exports = router;