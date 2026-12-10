const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
  customerName: { type: String, required: true },
  customerId: { type: String, default: '' },
  customerEmail: { type: String, default: '' },

  // Immutable Server-Side Order Price Snapshot
  mrpTotal: { type: Number, default: 0 },
  sellingTotal: { type: Number, default: 0 },
  subtotalAmount: { type: Number, default: 0 },
  itemOfferDiscount: { type: Number, default: 0 },
  bogoDiscount: { type: Number, default: 0 },
  couponDiscount: { type: Number, default: 0 },
  discountAmount: { type: Number, default: 0 },
  deliveryFee: { type: Number, default: 0 },
  couponCode: { type: String, default: '' },
  freeDelivery: { type: Boolean, default: false },
  totalSavings: { type: Number, default: 0 },
  totalAmount: { type: Number, required: true },
  appliedPromotions: { type: Array, default: [] },
  pricingSnapshotAt: { type: Date, default: Date.now },

  // Multi-Vendor Logic
  sellerId: { type: String, required: true },
  items: { type: Array, default: [] },

  // Delivery Address & Payment Details
  paymentId: { type: String, default: '' },
  deliveryNote: { type: String, default: '' },
  deliveryAddress: {
    label: { type: String, default: 'Home' },
    fullName: { type: String, default: '' },
    phone: { type: String, default: '' },
    houseNo: { type: String, default: '' },
    area: { type: String, default: '' },
    landmark: { type: String, default: '' },
    city: { type: String, default: '' },
    pincode: { type: String, default: '' },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null }
  },

  status: {
    type: String,
    enum: ['RECEIVED', 'PACKING', 'DISPATCHED', 'DELIVERED', 'CANCELLED'],
    default: 'RECEIVED'
  },

  // Cancellation & Refund Tracking
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, default: '' },
  refundMethod: {
    type: String,
    enum: ['NONE', 'WALLET', 'ORIGINAL_PAYMENT'],
    default: 'NONE'
  },
  refundStatus: {
    type: String,
    enum: ['NONE', 'INITIATED', 'COMPLETED', 'FAILED'],
    default: 'NONE'
  },
  refundAmount: { type: Number, default: 0 },
  refundId: { type: String, default: '' },
  stockDeducted: { type: Boolean, default: true },
  stockRestored: { type: Boolean, default: false },
  stockRestoredAt: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.models.Order || mongoose.model('Order', orderSchema);