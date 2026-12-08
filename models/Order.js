const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
  customerName: { type: String, required: true },
  customerId: { type: String, default: '' },
  totalAmount: { type: Number, required: true },

  // 🔥 NAYE FIELDS: Multi-Vendor Logic ke liye
  sellerId: { type: String, required: true },
  items: { type: Array, default: [] },

  // 🔥 REAL DELIVERY ADDRESS & PAYMENT DETAILS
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

  status: { type: String, enum: ['RECEIVED', 'PACKING', 'DISPATCHED', 'DELIVERED'], default: 'RECEIVED' }
}, { timestamps: true });

module.exports = mongoose.model('Order', orderSchema);