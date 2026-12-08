const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
  title: { type: String, required: true },
  price: { type: Number, required: true },
  imagePath: { type: String, required: true },
  category: { type: String, required: true }, // <-- NAYA FIELD
  sellerId: { type: String, required: true },
  inStock: { type: Boolean, default: true },
  stock: { type: Number, default: 25 },
}, { timestamps: true });

module.exports = mongoose.model('Product', productSchema);