const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const User = require('../models/User');

const hashSecret = (val) =>
  crypto.createHash('sha256').update(String(val || '')).digest('hex');

const sendAuthEmail = async ({ to, subject, html }) => {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  const senderEmail = String(process.env.EMAIL_USER || '').trim();

  if (!apiKey || !senderEmail) {
    throw new Error('BREVO_API_KEY or EMAIL_USER is missing on the server.');
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify({
      sender: { name: 'Zippy Express', email: senderEmail },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.message || `Email API failed (${res.status})`);
  }

  return true;
};

router.post('/register', async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      role,
      phone = '',
      vehicleType = 'Bike',
      referralCode = '',
    } = req.body;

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
      referredBy: String(referralCode || '').trim().toUpperCase(),
      referralCode: `ZIPPY-${String(name || 'USR')
        .replace(/\s+/g, '')
        .slice(0, 4)
        .toUpperCase()}${Math.floor(10 + Math.random() * 90)}`,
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

router.post('/forgot-password/request', async (req, res) => {
  try {
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return res.status(400).json({ message: 'Email is required.' });
    }
    const user = await User.findOne({ email: cleanEmail });
    if (!user) {
      return res.status(404).json({ message: 'No account found with this email.' });
    }

    const otp = String(Math.floor(100000 + Math.random() * 900000));
    user.resetOtpHash = hashSecret(otp);
    user.resetOtpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();

    await sendAuthEmail({
      to: cleanEmail,
      subject: 'Zippy Password Reset OTP',
      html: `<p>Your Zippy password reset OTP is <b>${otp}</b>. It expires in 10 minutes.</p>`,
    });

    res.status(200).json({ message: '6-digit reset OTP sent to your email.' });
  } catch (error) {
    console.error('[FORGOT PASSWORD ERROR]', error.message);
    res.status(500).json({ message: error.message || 'Failed to send OTP email.' });
  }
});

router.post('/forgot-password/reset', async (req, res) => {
  try {
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const cleanOtp = String(req.body?.otp || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (!cleanEmail || !cleanOtp || newPassword.length < 6) {
      return res.status(400).json({
        message: 'Provide email, 6-digit OTP, and a new password (min 6 chars).',
      });
    }

    const user = await User.findOne({ email: cleanEmail });
    if (
      !user ||
      !user.resetOtpHash ||
      !user.resetOtpExpiresAt ||
      user.resetOtpExpiresAt < new Date() ||
      user.resetOtpHash !== hashSecret(cleanOtp)
    ) {
      return res.status(400).json({ message: 'Invalid or expired OTP.' });
    }

    user.password = newPassword;
    user.resetOtpHash = '';
    user.resetOtpExpiresAt = null;
    await user.save();

    res.status(200).json({ message: 'Password updated! You can sign in now.' });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.post('/magic-link/request', async (req, res) => {
  try {
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return res.status(400).json({ message: 'Email is required.' });
    }

    const user = await User.findOne({ email: cleanEmail });
    if (!user) {
      return res.status(404).json({ message: 'No account found with this email.' });
    }

    const token = String(Math.floor(100000 + Math.random() * 900000));
    user.magicTokenHash = hashSecret(token);
    user.magicTokenExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();

    await sendAuthEmail({
      to: cleanEmail,
      subject: 'Your Zippy Magic Sign-In Code',
      html: `<p>Use this one-time Magic Sign-In code to log in instantly: <b>${token}</b> (valid for 10 mins).</p>`,
    });

    res.status(200).json({ message: 'Magic sign-in code sent to your email.' });
  } catch (error) {
    console.error('[MAGIC LINK ERROR]', error.message);
    res.status(500).json({ message: error.message || 'Failed to send magic code.' });
  }
});

router.post('/magic-link/verify', async (req, res) => {
  try {
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const cleanToken = String(req.body?.token || '').trim();

    const user = await User.findOne({ email: cleanEmail });
    if (
      !user ||
      !user.magicTokenHash ||
      !user.magicTokenExpiresAt ||
      user.magicTokenExpiresAt < new Date() ||
      user.magicTokenHash !== hashSecret(cleanToken)
    ) {
      return res.status(400).json({ message: 'Invalid or expired magic code.' });
    }

    user.magicTokenHash = '';
    user.magicTokenExpiresAt = null;
    await user.save();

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
module.exports = router;