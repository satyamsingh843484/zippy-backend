const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
require('dotenv').config(); // .env file ko read karne ke liye

const app = express();
const http = require('http');
const { Server } = require('socket.io');

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" }
});

// Socket.io logic
io.on('connection', (socket) => {
  console.log('🟢 A user connected');
  
  // Jab customer payment karega, ye track-order event trigger hoga
  socket.on('track-order', (orderId) => {
    console.log(`Order ${orderId} placed successfully.`);
  });
});
const PORT = process.env.PORT || 8080;

// Middlewares
app.use(
  cors({
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  })
);
app.use(express.json());

// Upload folder ko public banana (Taki frontend me images dikh sake)
app.use('/uploads', express.static('uploads'));
// Routes Import
const authRoutes = require('./routes/auth');
app.use('/api/auth', authRoutes);

// YAHAN NAYA ROUTE ADD KARO 👇
const productRoutes = require('./routes/products');
app.use('/api/products', productRoutes);

// YAHAN NAYA ORDERS ROUTE ADD KARO 👇
const orderRoutes = require('./routes/orders');
app.use('/api/orders', orderRoutes);

//PAYMENT ROUTE
const paymentRoutes = require('./routes/payment');
app.use('/api/payment', paymentRoutes);

//ADMIN ROUTE
const adminRoutes = require('./routes/admin');
app.use('/api/admin', adminRoutes);

// 🔥 REAL DELIVERY ADDRESSES ROUTE
const addressRoutes = require('./routes/addresses');
app.use('/api/addresses', addressRoutes);
// 🔥 REAL ZIPPY WALLET ROUTE
const walletRoutes = require('./routes/wallet');
app.use('/api/wallet', walletRoutes);
app.use('/api/coupons', require('./routes/coupons'));
app.use('/api/promotions', require('./routes/promotions'));
app.use('/api/tickets', require('./routes/tickets'));

const ReviewSchema = new mongoose.Schema({
  productId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  title: { type: String, required: true },
  comment: { type: String, required: true },
  verified: { type: Boolean, default: true },
  helpful: { type: Number, default: 0 },
  tag: { type: String, default: 'Verified Buyer' },
  createdAt: { type: Date, default: Date.now },
});

const Review = mongoose.models.Review || mongoose.model('Review', ReviewSchema);

app.get('/api/products/:productId/reviews', async (req, res) => {
  try {
    const reviews = await Review.find({ productId: req.params.productId }).sort({ createdAt: -1 });
    res.json(reviews);
  } catch (err) {
    res.status(500).json({ message: 'Failed to load reviews' });
  }
});

app.post('/api/products/:productId/reviews', async (req, res) => {
  try {
    const { name, rating, title, comment } = req.body;
    const review = await Review.create({
      productId: req.params.productId,
      name: name || 'Zippy Customer',
      rating: Number(rating),
      title,
      comment,
      tag: Number(rating) >= 4 ? 'Recommended' : 'Customer Feedback',
    });
    res.status(201).json(review);
  } catch (err) {
    res.status(500).json({ message: 'Failed to save review' });
  }
});

app.post('/api/products/:productId/reviews/:reviewId/helpful', async (req, res) => {
  try {
    const updated = await Review.findByIdAndUpdate(
      req.params.reviewId,
      { $inc: { helpful: 1 } },
      { new: true }
    );
    res.json(updated);
  } catch (err) {
    res.status(500).json({ message: 'Failed to update vote' });
  }
});

// ==========================================
// 1. MONGODB DATABASE CONNECTION
// ==========================================
mongoose.connect(process.env.MONGO_URI)
  .then(() => {
      console.log('✅☁️ Cloud MongoDB Database Connected Successfully!');
  })
  .catch((error) => {
      console.log('❌ MongoDB Connection Error:', error.message);
  });

// ==========================================
// 2. BASIC ROUTE
// ==========================================
app.get('/', (req, res) => {
    res.send("Zippy Backend is Live with Database! 🚀");
});

// Server & WebSockets Start
server.listen(PORT, () => {
    console.log(`✅ Zippy Server & WebSockets running on http://localhost:${PORT}`);
});