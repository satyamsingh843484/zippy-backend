const express = require('express');
const router = express.Router();
const User = require('../models/User');

router.post('/register', async (req, res) => {
  try {
    const { name, email, password, role, phone = '', vehicleType = 'Bike' } = req.body;

    let user = await User.findOne({ email });
    if (user) return res.status(400).json({ message: 'User already exists' });

    let secureRole = 'CUSTOMER';
    if (role === 'SELLER') {
      secureRole = 'PENDING_SELLER';
    } else if (role === 'RIDER') {
      secureRole = 'PENDING_RIDER';
    } else if (role === 'ADMIN') {
      secureRole = 'CUSTOMER';
    }

    user = new User({
      name,
      email,
      password,
      role: secureRole,
      phone: String(phone || '').trim(),
      vehicleType: String(vehicleType || 'Bike').trim(),
      isOnline: false,
    });
    await user.save();

    res.status(201).json({
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      isOnline: user.isOnline,
      vehicleType: user.vehicleType,
    });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.post('/login', async (req, res) => {
  try {
    const email = req.query.email || req.body.email;
    const password = req.query.password || req.body.password;

    const user = await User.findOne({ email, password });
    if (!user) return res.status(401).json({ message: 'Invalid credentials' });

    res.status(200).json({
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone || '',
      isOnline: Boolean(user.isOnline),
      vehicleType: user.vehicleType || 'Bike',
    });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.get('/user/:id', async (req, res) => {
  try {
    const param = req.params.id;
    let user = null;

    if (/^[0-9a-fA-F]{24}$/.test(param)) {
      user = await User.findById(param).select('-password');
    }
    if (!user) {
      user = await User.findOne({ email: param }).select('-password');
    }
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.status(200).json({
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone || '',
      isOnline: Boolean(user.isOnline),
      vehicleType: user.vehicleType || 'Bike',
    });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.patch('/rider/:id/online', async (req, res) => {
  try {
    const { isOnline } = req.body || {};
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { $set: { isOnline: Boolean(isOnline) } },
      { new: true }
    ).select('-password');

    if (!user) return res.status(404).json({ message: 'Rider not found' });

    res.status(200).json({
      id: user._id,
      isOnline: Boolean(user.isOnline),
    });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

module.exports = router;