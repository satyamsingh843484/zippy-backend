const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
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
    vehicleType: { type: String, default: 'Bike' },
    isOnline: { type: Boolean, default: false },
    referralCode: { type: String, default: '' },
    referredBy: { type: String, default: '' },
    resetOtpHash: { type: String, default: '' },
    resetOtpExpiresAt: { type: Date, default: null },
    magicTokenHash: { type: String, default: '' },
    magicTokenExpiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', UserSchema);