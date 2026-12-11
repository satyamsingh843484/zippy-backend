const express = require('express');
const router = express.Router();
const Razorpay = require('razorpay');
const crypto = require('crypto');

const getRazorpay = () => {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) {
    throw new Error('Missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET in environment variables');
  }
  return new Razorpay({ key_id, key_secret });
};

// API 1: Naya Order Create Karna
router.post('/create-order', async (req, res) => {
  try {
    const razorpay = getRazorpay();
    const options = {
      amount: Math.round(Number(req.body.amount) * 100), // ₹1 = 100 paise
      currency: 'INR',
      receipt: 'receipt_' + Math.random().toString(36).substring(7),
    };

    const order = await razorpay.orders.create(options);
    res.status(200).json(order);
  } catch (error) {
    console.error('Razorpay Error:', error);
    res.status(500).json({ message: 'Payment initialization failed', error: error.message });
  }
});

// API 2: Payment Verify Karna
router.post('/verify-payment', async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keySecret) {
      return res.status(500).json({ message: 'Server payment secret is not configured' });
    }

    const sign = razorpay_order_id + '|' + razorpay_payment_id;
    const expectedSign = crypto
      .createHmac('sha256', keySecret)
      .update(sign.toString())
      .digest('hex');

    if (razorpay_signature === expectedSign) {
      return res.status(200).json({ message: 'Payment verified successfully' });
    }
    return res.status(400).json({ message: 'Invalid signature sent!' });
  } catch (error) {
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
});

// If your routes use `router`, add this:
router.post('/mobile-callback', express.urlencoded({ extended: true }), (req, res) => {
  const {
    razorpay_payment_id,
    razorpay_order_id,
    razorpay_signature,
  } = req.body || {};

  const payload = razorpay_payment_id
    ? {
        type: 'SUCCESS',
        data: {
          razorpay_payment_id,
          razorpay_order_id,
          razorpay_signature,
        },
      }
    : {
        type: 'FAILED',
        message:
          req.body?.['error[description]'] ||
          req.body?.error?.description ||
          'Payment cancelled or failed',
      };

  const safePayload = JSON.stringify(payload).replace(/</g, '\\u003c');

  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html>
  <body style="font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f4f7ff;color:#0f172a;font-weight:700;">
    <div>Completing payment...</div>
    <script>
      (function() {
        var msg = ${safePayload};
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify(msg));
        }
      })();
    </script>
  </body>
</html>`);
});

module.exports = router;