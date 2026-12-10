const mongoose = require('mongoose');

const sellerDiscountSchema = new mongoose.Schema(
  {
    isActive: { type: Boolean, default: false },
    discountType: {
      type: String,
      enum: ['PERCENTAGE', 'FLAT'],
      default: 'PERCENTAGE',
    },
    discountValue: { type: Number, default: 0, min: 0 },
    discountedPrice: { type: Number, default: null },
    badgeLabel: { type: String, default: '' },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    approvalStatus: {
      type: String,
      enum: ['NONE', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'NONE',
    },
    rejectionReason: { type: String, default: '' },
    reviewedBy: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

const productSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    mrp: { type: Number, default: null, min: 0 },
    price: { type: Number, required: true, min: 0 }, // Base selling price (must be <= mrp)
    imagePath: { type: String, required: true },
    category: { type: String, required: true, trim: true },
    sellerId: { type: String, required: true, index: true },
    inStock: { type: Boolean, default: true },
    stock: { type: Number, default: 25, min: 0 },
    sellerDiscount: { type: sellerDiscountSchema, default: () => ({}) },
  },
  { timestamps: true }
);

// Keep mrp valid on every save without breaking existing products
productSchema.pre('save', function () {
  const basePrice = Math.max(0, Number(this.price) || 0);
  this.price = basePrice;
  if (!this.mrp || Number(this.mrp) < basePrice) {
    this.mrp = basePrice;
  }
});

module.exports = mongoose.models.Product || mongoose.model('Product', productSchema);