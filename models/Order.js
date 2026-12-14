const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
  customerName: { type: String, required: true },
  customerId: { type: String, default: '', index: true },
  customerEmail: { type: String, default: '' },

  mrpTotal: { type: Number, default: 0 },
  sellingTotal: { type: Number, default: 0 },
  subtotalAmount: { type: Number, default: 0 },
  itemOfferDiscount: { type: Number, default: 0 },
  bogoDiscount: { type: Number, default: 0 },
  couponDiscount: { type: Number, default: 0 },
  discountAmount: { type: Number, default: 0 },
  deliveryFee: { type: Number, default: 0 },
  codFee: { type: Number, default: 0 },
  couponCode: { type: String, default: '' },
  freeDelivery: { type: Boolean, default: false },
  totalSavings: { type: Number, default: 0 },
  totalAmount: { type: Number, required: true },
  appliedPromotions: { type: Array, default: [] },
  pricingSnapshotAt: { type: Date, default: Date.now },

  sellerId: { type: String, required: true, index: true },
  riderId: { type: String, default: '', index: true },
  riderName: { type: String, default: '' },
  riderPhone: { type: String, default: '' },
  riderLat: { type: Number, default: null },
  riderLng: { type: Number, default: null },
  acceptedAt: { type: Date, default: null },
  pickedUpAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null },
  deliveryOtpEnc: { type: String, default: '' },
  deliveryOtpHash: { type: String, default: '' },
  deliveryOtpSalt: { type: String, default: '' },
  deliveryOtpVerified: { type: Boolean, default: false },
  deliveryOtpVerifiedAt: { type: Date, default: null },
  deliveryOtpAttempts: { type: Number, default: 0 },
  items: { type: Array, default: [] },

  paymentMethod: {
    type: String,
    enum: ['RAZORPAY', 'WALLET', 'COD'],
    default: 'RAZORPAY'
  },
  paymentStatus: {
    type: String,
    enum: ['PENDING', 'PAID', 'REFUNDED', 'FAILED'],
    default: 'PAID'
  },
  paymentId: { type: String, default: '' },
  cashToCollect: { type: Number, default: 0 },
  cashCollectedAt: { type: Date, default: null },
  cashCollectedBy: { type: String, default: '' },
  idempotencyKey: { type: String, default: undefined, index: true, sparse: true },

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