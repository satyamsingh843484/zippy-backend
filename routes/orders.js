const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Coupon = require('../models/Coupon');

// API 1: Customer Order Place Karega (Checkout + Server-Side Coupon Enforcement)
router.post('/place', async (req, res) => {
  try {
    const {
      customerName,
      customerId,
      cart = [],
      deliveryAddress,
      deliveryNote,
      paymentId,
      couponCode,
      deliveryFee = 0,
    } = req.body;

    if (!Array.isArray(cart) || cart.length === 0) {
      return res.status(400).json({ message: 'Cart is empty' });
    }

    // 1. Group items by seller & calculate exact cart subtotal server-side
    const sellerOrders = {};
    let cartSubtotal = 0;

    cart.forEach((item) => {
      const sId = item.sellerId || 'ADMIN_CAFE';
      const itemPrice = Math.max(0, Number(item.price) || 0);
      const itemQty = Math.max(1, Number(item.quantity) || 1);
      const lineTotal = itemPrice * itemQty;

      if (!sellerOrders[sId]) {
        sellerOrders[sId] = { items: [], subtotal: 0 };
      }
      sellerOrders[sId].items.push(item);
      sellerOrders[sId].subtotal += lineTotal;
      cartSubtotal += lineTotal;
    });

    // 2. Server-side coupon validation & atomic redemption (prevents single-use abuse)
    const cleanCode = String(couponCode || '').trim().toUpperCase();
    const effectiveUserId =
      String(customerId || '').trim() ||
      String(deliveryAddress?.phone || '').trim() ||
      null;

    let appliedCouponCode = '';
    let totalItemDiscount = 0;
    let freeDelivery = false;
    let finalDeliveryFee = Math.max(0, Number(deliveryFee) || 0);

    if (cleanCode) {
      const evalResult = await Coupon.evaluate({
        code: cleanCode,
        subtotal: cartSubtotal,
        deliveryFee: finalDeliveryFee,
        userId: effectiveUserId,
      });

      if (!evalResult.valid) {
        return res
          .status(evalResult.status || 400)
          .json({ message: evalResult.message });
      }

      const redeemResult = await Coupon.redeem({
        code: cleanCode,
        userId: effectiveUserId,
      });

      if (!redeemResult.redeemed) {
        return res.status(409).json({ message: redeemResult.message });
      }

      appliedCouponCode = evalResult.coupon.code;
      freeDelivery = Boolean(evalResult.freeDelivery);
      finalDeliveryFee = evalResult.finalDeliveryFee;
      totalItemDiscount = freeDelivery ? 0 : evalResult.discountAmount;
    }

    // 3. Distribute coupon discount proportionally across sellers (handles rounding accurately)
    const sellerIds = Object.keys(sellerOrders);
    let remainingDiscount = totalItemDiscount;
    const savedOrders = [];

    for (let i = 0; i < sellerIds.length; i++) {
      const sId = sellerIds[i];
      const sellerSubtotal = sellerOrders[sId].subtotal;

      let sellerDiscount = 0;
      if (totalItemDiscount > 0 && cartSubtotal > 0) {
        if (i === sellerIds.length - 1) {
          sellerDiscount = Math.min(sellerSubtotal, remainingDiscount);
        } else {
          sellerDiscount = Math.min(
            sellerSubtotal,
            Math.round((sellerSubtotal / cartSubtotal) * totalItemDiscount)
          );
          remainingDiscount = Math.max(0, remainingDiscount - sellerDiscount);
        }
      }

      const sellerFinalTotal = Math.max(0, sellerSubtotal - sellerDiscount);

      const newOrder = new Order({
        customerName,
        customerId: customerId || '',
        subtotalAmount: sellerSubtotal,
        discountAmount: sellerDiscount,
        deliveryFee: i === 0 ? finalDeliveryFee : 0,
        couponCode: appliedCouponCode,
        freeDelivery,
        totalAmount: sellerFinalTotal,
        sellerId: sId,
        items: sellerOrders[sId].items,
        paymentId: paymentId || '',
        deliveryNote: deliveryNote || '',
        deliveryAddress: deliveryAddress || {},
      });

      const saved = await newOrder.save();
      savedOrders.push(saved);
    }

    res.status(201).json({
      message: 'Multi-Vendor Order placed successfully! ⚡',
      orders: savedOrders,
      couponApplied: appliedCouponCode
        ? {
            code: appliedCouponCode,
            discountAmount: freeDelivery ? Number(deliveryFee) || 0 : totalItemDiscount,
            freeDelivery,
          }
        : null,
    });
  } catch (error) {
    console.error('Order placement error:', error);
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

// API 2: Saare Orders Fetch Karna (Customer Account ke liye)
router.get('/all', async (req, res) => {
  try {
    const orders = await Order.find().sort({ createdAt: -1 });
    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

// API 3: Sirf specific seller ke orders lana
router.get('/seller/:sellerId', async (req, res) => {
  try {
    const orders = await Order.find({ sellerId: req.params.sellerId }).sort({ createdAt: -1 });
    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

// API 4: Order Status Update Karna
router.post('/update', async (req, res) => {
  try {
    const orderId = req.query.orderId;
    const status = req.query.status;

    const updatedOrder = await Order.findByIdAndUpdate(orderId, { status }, { new: true });
    res.status(200).json({ message: 'Order status updated!', order: updatedOrder });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

module.exports = router;