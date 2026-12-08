const mongoose = require('mongoose');

const addressSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  label: { type: String, enum: ['Home', 'Work', 'Other'], default: 'Home' },
  fullName: { type: String, required: true },
  phone: { type: String, required: true },
  houseNo: { type: String, required: true },
  area: { type: String, required: true },
  landmark: { type: String, default: '' },
  city: { type: String, required: true },
  pincode: { type: String, required: true },
  lat: { type: Number, default: null },
  lng: { type: Number, default: null }
}, { timestamps: true });

module.exports = mongoose.model('Address', addressSchema);