const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    role: {
      type: String,
      enum: [
  'CUSTOMER',
  'PENDING_SELLER',
  'SELLER',
  'ADMIN',
  'REJECTED_SELLER',
  'PENDING_RIDER',
  'RIDER',
  'REJECTED_RIDER',
],
      default: 'CUSTOMER',
    },
    phone: { type: String, default: '' },
    isOnline: { type: Boolean, default: false },
    vehicleType: { type: String, default: 'Bike' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', userSchema);