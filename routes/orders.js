const express = require('express');
const router = express.Router();
const Razorpay = require('razorpay');
const crypto = require('crypto');
const {
  generateDeliveryOtp,
  encryptOtp,
  decryptOtp,
  hashOtp,
  verifyOtpHash,
} = require('../utils/otpCrypto');
const Order = require('../models/Order');
const Coupon = require('../models/Coupon');
const Wallet = require('../models/Wallet');
const { sendOrderEmail } = require('../utils/sendOrderEmail');
const {
  evaluateCartPricing,
  recordPromotionUsage,
} = require('../utils/pricingEngine');
const {
  reserveStockAtomically,
  restoreStockAtomically,
} = require('../utils/stockManager');

const COD_CONFIG = {
  ENABLED: true,
  HANDLING_FEE: 15,
  MAX_ORDER_AMOUNT: 2000,
};

const getRazorpay = () => {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) {
    throw new Error('Missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET in environment variables');
  }
  return new Razorpay({ key_id, key_secret });
};

const formatOrderTag = (orderId) =>
  `ZIP-${String(orderId || '').slice(-6).toUpperCase()}`;

const stripOtpSecrets = (orderDoc) => {
  const obj = orderDoc?.toObject ? orderDoc.toObject() : { ...orderDoc };
  delete obj.deliveryOtpEnc;
  delete obj.deliveryOtpHash;
  delete obj.deliveryOtpSalt;
  return obj;
};

const attachCustomerOtp = (orderDoc) => {
  const obj = orderDoc?.toObject ? orderDoc.toObject() : { ...orderDoc };
  const isActive = obj.status !== 'DELIVERED' && obj.status !== 'CANCELLED';
  const plainOtp = isActive && obj.deliveryOtpEnc ? decryptOtp(obj.deliveryOtpEnc) : '';
  delete obj.deliveryOtpEnc;
  delete obj.deliveryOtpHash;
  delete obj.deliveryOtpSalt;
  return {
    ...obj,
    deliveryOtp: plainOtp,
  };
};

router.get('/cod-config', (req, res) => {
  res.status(200).json({
    enabled: COD_CONFIG.ENABLED,
    handlingFee: COD_CONFIG.HANDLING_FEE,
    maxOrderAmount: COD_CONFIG.MAX_ORDER_AMOUNT,
  });
});

router.post('/place', async (req, res) => {
  try {
    const {
      customerName,
      customerId,
      customerEmail,
      cart = [],
      deliveryAddress,
      deliveryNote,
      paymentId,
      paymentMethod,
      idempotencyKey,
      couponCode,
    } = req.body;

    if (!Array.isArray(cart) || cart.length === 0) {
      return res.status(400).json({ message: 'Cart is empty' });
    }

    const cleanIdempotencyKey = String(idempotencyKey || '').trim();
    if (cleanIdempotencyKey) {
      const existingOrders = await Order.find({ idempotencyKey: cleanIdempotencyKey });
      if (existingOrders.length > 0) {
        return res.status(200).json({
          message: 'Order already placed',
          orders: existingOrders,
          duplicate: true,
        });
      }
    }

    const rawMethod = String(paymentMethod || '').trim().toUpperCase();
    const resolvedMethod =
      rawMethod === 'COD'
        ? 'COD'
        : rawMethod === 'WALLET' || String(paymentId || '').startsWith('ZIPPY_WALLET')
        ? 'WALLET'
        : 'RAZORPAY';
    const isCOD = resolvedMethod === 'COD';

    const resolvedEmail =
      String(customerEmail || '').trim() ||
      (String(customerId || '').includes('@') ? String(customerId).trim() : '');

    const cleanCode = String(couponCode || '').trim().toUpperCase();
    const effectiveUserId =
      String(customerId || '').trim() ||
      String(deliveryAddress?.phone || '').trim() ||
      null;

    let isNewUser = null;
    if (effectiveUserId) {
      const priorOrder = await Order.exists({
        customerId: effectiveUserId,
        status: { $ne: 'CANCELLED' },
      });
      isNewUser = !priorOrder;
    }

    const cartPricing = await evaluateCartPricing({
      cart,
      couponCode: cleanCode,
      userId: effectiveUserId,
      isNewUser,
    });

    if (!cartPricing.valid) {
      return res
        .status(cartPricing.status || 400)
        .json({ message: cartPricing.message || 'Unable to price cart' });
    }

    if (cleanCode && cartPricing.couponError) {
      return res.status(400).json({ message: cartPricing.couponError });
    }

    if (isCOD) {
      if (!COD_CONFIG.ENABLED) {
        return res.status(400).json({ message: 'Cash on Delivery is currently unavailable.' });
      }
      if (Number(cartPricing.grandTotal || 0) > COD_CONFIG.MAX_ORDER_AMOUNT) {
        return res.status(400).json({
          message: `Cash on Delivery is only available for orders up to ₹${COD_CONFIG.MAX_ORDER_AMOUNT}.`,
        });
      }
    }

    const codFee = isCOD ? COD_CONFIG.HANDLING_FEE : 0;

    if (cartPricing.hasStockIssues && cartPricing.stockErrors?.length > 0) {
      return res.status(409).json({
        message: cartPricing.stockErrors[0],
        stockErrors: cartPricing.stockErrors,
      });
    }

    const stockReservation = await reserveStockAtomically(cartPricing.items);
    if (!stockReservation.ok) {
      return res.status(stockReservation.status || 409).json({
        message: stockReservation.message,
        failedItem: stockReservation.failedItem || null,
      });
    }

    let appliedCouponCode = '';
    if (cartPricing.couponApplied?.code) {
      const redeemResult = await Coupon.redeem({
        code: cartPricing.couponApplied.code,
        userId: effectiveUserId,
      });
      if (!redeemResult.redeemed) {
        await restoreStockAtomically(stockReservation.reserved);
        return res.status(409).json({ message: redeemResult.message });
      }
      appliedCouponCode = cartPricing.couponApplied.code;
    }

    const sellerOrders = {};
    cartPricing.items.forEach((item) => {
      const sId = item.sellerId || 'ADMIN_CAFE';
      if (!sellerOrders[sId]) {
        sellerOrders[sId] = {
          items: [],
          mrpTotal: 0,
          sellingTotal: 0,
          subtotalBeforeBogo: 0,
          bogoDiscount: 0,
          subtotalAfterPromos: 0,
        };
      }
      sellerOrders[sId].items.push(item);
      sellerOrders[sId].mrpTotal += Number(item.lineMrp || 0);
      sellerOrders[sId].sellingTotal += Number(item.lineSelling || 0);
      sellerOrders[sId].subtotalBeforeBogo += Number(item.price || 0) * Number(item.quantity || 1);
      sellerOrders[sId].bogoDiscount += Number(item.bogoDiscount || 0);
      sellerOrders[sId].subtotalAfterPromos += Number(item.lineTotal || 0);
    });

    const sellerIds = Object.keys(sellerOrders);
    let remainingCouponDiscount = Number(cartPricing.couponDiscount || 0);
    const savedOrders = [];
    const snapshotTime = new Date();

    try {
      for (let i = 0; i < sellerIds.length; i++) {
        const sId = sellerIds[i];
        const bucket = sellerOrders[sId];

        let sellerCouponDiscount = 0;
        if (cartPricing.couponDiscount > 0 && cartPricing.subtotalAfterPromos > 0) {
          if (i === sellerIds.length - 1) {
            sellerCouponDiscount = Math.min(bucket.subtotalAfterPromos, remainingCouponDiscount);
          } else {
            sellerCouponDiscount = Math.min(
              bucket.subtotalAfterPromos,
              Math.round(
                (bucket.subtotalAfterPromos / cartPricing.subtotalAfterPromos) *
                  cartPricing.couponDiscount
              )
            );
            remainingCouponDiscount = Math.max(0, remainingCouponDiscount - sellerCouponDiscount);
          }
        }

        const sellerItemOfferDiscount = Math.max(
          0,
          bucket.mrpTotal - bucket.subtotalBeforeBogo
        );
        const sellerFinalTotal = Math.max(0, bucket.subtotalAfterPromos - sellerCouponDiscount);
        const sellerDeliveryFee = i === 0 ? cartPricing.deliveryFee : 0;
        const sellerCodFee = i === 0 ? codFee : 0;
        const sellerCashToCollect = isCOD
          ? Math.max(0, Math.round(sellerFinalTotal + sellerDeliveryFee + sellerCodFee))
          : 0;
        const sellerDeliverySavings =
          i === 0 ? Math.max(0, cartPricing.baseDeliveryFee - cartPricing.deliveryFee) : 0;
        const sellerTotalSavings =
          sellerItemOfferDiscount +
          bucket.bogoDiscount +
          sellerCouponDiscount +
          sellerDeliverySavings;

        const plainOtp = generateDeliveryOtp();
        const otpSalt = crypto.randomBytes(8).toString('hex');
        const deliveryOtpEnc = encryptOtp(plainOtp);
        const deliveryOtpHash = hashOtp(plainOtp, otpSalt);

        const newOrder = new Order({
          customerName,
          customerId: customerId || '',
          customerEmail: resolvedEmail,
          mrpTotal: bucket.mrpTotal,
          sellingTotal: bucket.sellingTotal,
          subtotalAmount: bucket.subtotalAfterPromos,
          itemOfferDiscount: sellerItemOfferDiscount,
          bogoDiscount: bucket.bogoDiscount,
          couponDiscount: sellerCouponDiscount,
          discountAmount: sellerCouponDiscount + bucket.bogoDiscount,
          deliveryFee: sellerDeliveryFee,
          codFee: sellerCodFee,
          couponCode: appliedCouponCode,
          freeDelivery: Boolean(cartPricing.freeDelivery),
          totalSavings: sellerTotalSavings,
          totalAmount: sellerFinalTotal,
          appliedPromotions: cartPricing.appliedPromotions || [],
          pricingSnapshotAt: snapshotTime,
          sellerId: sId,
          items: bucket.items,
          paymentMethod: resolvedMethod,
          paymentStatus: isCOD ? 'PENDING' : 'PAID',
          paymentId: isCOD ? `COD_${Date.now()}` : paymentId || '',
          cashToCollect: sellerCashToCollect,
          ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
          deliveryNote: deliveryNote || '',
          deliveryAddress: deliveryAddress || {},
          stockDeducted: true,
          stockRestored: false,
          deliveryOtpEnc,
          deliveryOtpHash,
          deliveryOtpSalt: otpSalt,
          deliveryOtpVerified: false,
          deliveryOtpAttempts: 0,
        });

        const saved = await newOrder.save();
        savedOrders.push(saved);
      }
    } catch (orderSaveErr) {
      if (stockReservation?.reserved?.length > 0) {
        await restoreStockAtomically(stockReservation.reserved);
      }
      throw orderSaveErr;
    }

    if (cartPricing.appliedPromotionIds?.length > 0) {
      await recordPromotionUsage(cartPricing.appliedPromotionIds, effectiveUserId);
    }

    if (resolvedEmail) {
      sendOrderEmail({
        type: 'PLACED',
        toEmail: resolvedEmail,
        orderId: savedOrders[0]?._id,
        customerName,
        items: cartPricing.items,
        totalAmount: cartPricing.grandTotal + codFee,
        discountAmount:
          cartPricing.couponDiscount +
          cartPricing.bogoSavings +
          (cartPricing.freeDeliveryByCoupon ? cartPricing.baseDeliveryFee : 0),
        couponCode: appliedCouponCode,
        deliveryFee: cartPricing.deliveryFee,
        deliveryAddress,
      }).catch((err) => console.error('Order placed email error:', err));
    }

    res.status(201).json({
      message: isCOD
        ? 'COD Order placed successfully! Pay cash on delivery.'
        : 'Multi-Vendor Order placed successfully! ⚡',
      orders: savedOrders.map(attachCustomerOtp),
      couponApplied: cartPricing.couponApplied,
      pricingSummary: {
        mrpTotal: cartPricing.mrpTotal,
        sellingTotal: cartPricing.sellingTotal,
        subtotalAfterPromos: cartPricing.subtotalAfterPromos,
        itemOfferSavings: cartPricing.itemOfferSavings,
        bogoSavings: cartPricing.bogoSavings,
        couponDiscount: cartPricing.couponDiscount,
        deliveryFee: cartPricing.deliveryFee,
        codFee,
        grandTotal: cartPricing.grandTotal + codFee,
        totalSavings: cartPricing.totalSavings,
        appliedPromotions: cartPricing.appliedPromotions,
      },
    });
  } catch (error) {
    console.error('Order placement error:', error);
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.get('/all', async (req, res) => {
  try {
    const orders = await Order.find()
      .select('-deliveryOtpEnc -deliveryOtpHash -deliveryOtpSalt')
      .sort({ createdAt: -1 });
    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.get('/user/:userId', async (req, res) => {
  try {
    const uid = String(req.params.userId || '').trim();
    const email = String(req.query.email || '').trim().toLowerCase();

    const orFilters = [];
    if (uid && uid !== 'undefined' && uid !== 'null') {
      orFilters.push({ customerId: uid });
    }
    if (email) {
      orFilters.push({ customerEmail: email });
      orFilters.push({ customerId: email });
    }

    if (orFilters.length === 0) {
      return res.status(200).json([]);
    }

    const orders = await Order.find({ $or: orFilters })
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json(orders.map(attachCustomerOtp));
  } catch (error) {
    res.status(500).json({ message: 'Failed to load user orders', error: error.message });
  }
});

router.get('/seller/:sellerId', async (req, res) => {
  try {
    const orders = await Order.find({ sellerId: req.params.sellerId })
      .select('-deliveryOtpEnc -deliveryOtpHash -deliveryOtpSalt')
      .sort({ createdAt: -1 });
    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.post('/update', async (req, res) => {
  try {
    const orderId = req.query.orderId;
    const status = req.query.status;

    const existingOrder = await Order.findById(orderId);
    if (!existingOrder) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (existingOrder.status === 'CANCELLED') {
      return res.status(400).json({ message: 'Cancelled orders cannot be updated' });
    }

    const updatedOrder = await Order.findByIdAndUpdate(
      orderId,
      { status },
      { new: true, runValidators: true }
    );
    const io = req.app.get('io');
    if (io && updatedOrder) {
      io.to(String(updatedOrder._id)).emit('status-update', updatedOrder.status);
    }

    if (
      updatedOrder?.customerEmail &&
      ['PACKING', 'DISPATCHED', 'DELIVERED'].includes(status)
    ) {
      sendOrderEmail({
        type: status,
        toEmail: updatedOrder.customerEmail,
        orderId: updatedOrder._id,
        customerName: updatedOrder.customerName,
        items: updatedOrder.items,
        totalAmount: updatedOrder.totalAmount + Number(updatedOrder.codFee || 0),
        discountAmount: updatedOrder.discountAmount,
        couponCode: updatedOrder.couponCode,
        deliveryFee: updatedOrder.deliveryFee,
        deliveryAddress: updatedOrder.deliveryAddress,
      }).catch((err) => console.error('Status update email error:', err));
    }

    res.status(200).json({ message: 'Order status updated!', order: updatedOrder });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.patch('/:id/collect-cash', async (req, res) => {
  try {
    const { collectedBy = 'Delivery Partner', markDelivered = true } = req.body || {};
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (order.paymentMethod !== 'COD') {
      return res.status(400).json({ message: 'This order is not a Cash on Delivery order.' });
    }
    if (order.status === 'CANCELLED') {
      return res.status(400).json({ message: 'Cannot collect cash for a cancelled order.' });
    }
    if (order.paymentStatus === 'PAID') {
      return res.status(200).json({ message: 'Cash already collected.', order });
    }

    const updateFields = {
      paymentStatus: 'PAID',
      cashCollectedAt: new Date(),
      cashCollectedBy: String(collectedBy || 'Delivery Partner').trim(),
    };
    if (markDelivered) {
      updateFields.status = 'DELIVERED';
    }

    const updatedOrder = await Order.findByIdAndUpdate(
      req.params.id,
      { $set: updateFields },
      { new: true, runValidators: true }
    );

    const io = req.app.get('io');
    if (io && updatedOrder) {
      io.to(String(updatedOrder._id)).emit('status-update', updatedOrder.status);
    }

    if (markDelivered && updatedOrder?.customerEmail) {
      sendOrderEmail({
        type: 'DELIVERED',
        toEmail: updatedOrder.customerEmail,
        orderId: updatedOrder._id,
        customerName: updatedOrder.customerName,
        items: updatedOrder.items,
        totalAmount: updatedOrder.totalAmount + Number(updatedOrder.codFee || 0),
        discountAmount: updatedOrder.discountAmount,
        couponCode: updatedOrder.couponCode,
        deliveryFee: updatedOrder.deliveryFee,
        deliveryAddress: updatedOrder.deliveryAddress,
      }).catch((err) => console.error('COD delivered email error:', err));
    }

    res.status(200).json({
      message: 'Cash collected & payment marked PAID!',
      order: updatedOrder,
    });
  } catch (error) {
    console.error('Collect cash error:', error);
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.post('/cancel', async (req, res) => {
  try {
    const {
      orderId,
      refundMethod = 'WALLET',
      cancelReason = 'Cancelled by customer',
      userId = '',
    } = req.body;

    if (!orderId) {
      return res.status(400).json({ message: 'Order ID is required' });
    }

    const existingOrder = await Order.findById(orderId);
    if (!existingOrder) {
      return res.status(404).json({ message: 'Order not found' });
    }

    if (existingOrder.status === 'CANCELLED') {
      return res.status(400).json({ message: 'This order is already cancelled.' });
    }

    if (existingOrder.status !== 'RECEIVED') {
      return res.status(400).json({
        message: 'Order can no longer be cancelled because packing has already started.',
      });
    }

    const cleanReason = String(cancelReason || 'Cancelled by customer').trim();
    const requestedMethod =
      refundMethod === 'ORIGINAL_PAYMENT' ? 'ORIGINAL_PAYMENT' : 'WALLET';

    const isUnpaidCOD =
      existingOrder.paymentMethod === 'COD' && existingOrder.paymentStatus !== 'PAID';

    const refundAmount = isUnpaidCOD
      ? 0
      : Math.max(
          0,
          Math.round(Number(existingOrder.totalAmount || 0) + Number(existingOrder.deliveryFee || 0))
        );

    const paymentId = String(existingOrder.paymentId || '').trim();
    const isRazorpayPayment = paymentId.startsWith('pay_');
    const walletUserId = String(existingOrder.customerId || userId || '').trim();

    const effectiveRefundMethod =
      requestedMethod === 'ORIGINAL_PAYMENT' && isRazorpayPayment
        ? 'ORIGINAL_PAYMENT'
        : 'WALLET';

    if (effectiveRefundMethod === 'WALLET' && refundAmount > 0 && !walletUserId) {
      return res.status(400).json({
        message: 'Wallet account not found for this order. Please select Original Payment Method.',
      });
    }

    const lockedOrder = await Order.findOneAndUpdate(
      { _id: orderId, status: 'RECEIVED' },
      {
        $set: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: cleanReason,
          refundMethod: refundAmount > 0 ? effectiveRefundMethod : 'NONE',
          refundStatus: refundAmount > 0 ? 'INITIATED' : 'NONE',
          refundAmount,
        },
      },
      { new: true }
    );

    if (!lockedOrder) {
      return res.status(409).json({
        message: 'Order was already cancelled or started packing just now.',
      });
    }

    let finalRefundStatus = refundAmount > 0 ? 'INITIATED' : 'NONE';
    let finalRefundId = '';
    let updatedWalletBalance = null;
    let walletRefundedAmount = 0;
    let razorpayRefundedAmount = 0;

    try {
      if (refundAmount > 0) {
        const orderTag = formatOrderTag(lockedOrder._id);

        if (effectiveRefundMethod === 'WALLET') {
          const walletRef = `WREF_${Date.now()}`;
          const updatedWallet = await Wallet.findOneAndUpdate(
            { userId: walletUserId },
            {
              $inc: { balance: refundAmount },
              $push: {
                transactions: {
                  $each: [
                    {
                      type: 'CREDIT',
                      amount: refundAmount,
                      title: `Refund for Order #${orderTag}`,
                      referenceId: String(lockedOrder._id),
                      createdAt: new Date(),
                    },
                  ],
                  $position: 0,
                },
              },
            },
            { new: true, upsert: true, setDefaultsOnInsert: true }
          );

          finalRefundStatus = 'COMPLETED';
          finalRefundId = walletRef;
          updatedWalletBalance = updatedWallet.balance;
          walletRefundedAmount = refundAmount;
        } else {
          const razorpay = getRazorpay();
          const rzpPayment = await razorpay.payments.fetch(paymentId);
          const availablePaise = Math.max(
            0,
            Number(rzpPayment.amount || 0) - Number(rzpPayment.amount_refunded || 0)
          );
          const requestedPaise = Math.round(refundAmount * 100);
          const rzpPaiseToRefund = Math.min(requestedPaise, availablePaise);

          if (rzpPaiseToRefund > 0) {
            const rzpRefund = await razorpay.payments.refund(paymentId, {
              amount: rzpPaiseToRefund,
              speed: 'normal',
              notes: {
                orderId: String(lockedOrder._id),
                reason: cleanReason,
              },
            });
            finalRefundId = rzpRefund.id || '';
            razorpayRefundedAmount = Math.round(rzpPaiseToRefund / 100);
            finalRefundStatus = 'INITIATED';
          }

          const remainingRupees = Math.max(0, refundAmount - razorpayRefundedAmount);
          if (remainingRupees > 0 && walletUserId) {
            const updatedWallet = await Wallet.findOneAndUpdate(
              { userId: walletUserId },
              {
                $inc: { balance: remainingRupees },
                $push: {
                  transactions: {
                    $each: [
                      {
                        type: 'CREDIT',
                        amount: remainingRupees,
                        title: `Wallet Refund for Order #${orderTag}`,
                        referenceId: String(lockedOrder._id),
                        createdAt: new Date(),
                      },
                    ],
                    $position: 0,
                  },
                },
              },
              { new: true, upsert: true, setDefaultsOnInsert: true }
            );
            updatedWalletBalance = updatedWallet.balance;
            walletRefundedAmount = remainingRupees;
            if (!finalRefundId) {
              finalRefundId = `WREF_${Date.now()}`;
              finalRefundStatus = 'COMPLETED';
            }
          }
        }
      }
    } catch (refundError) {
      console.error('Refund failed, rolling back cancellation:', refundError);
      await Order.findByIdAndUpdate(orderId, {
        $set: {
          status: 'RECEIVED',
          cancelledAt: null,
          cancelReason: '',
          refundMethod: 'NONE',
          refundStatus: 'NONE',
          refundAmount: 0,
          refundId: '',
        },
      });
      return res.status(502).json({
        message: 'Refund could not be processed right now. Please try Zippy Wallet refund or retry.',
        error: refundError?.error?.description || refundError.message,
      });
    }

    let stockRestoredNow = false;
    let restockedUnits = 0;
    if (lockedOrder.stockDeducted !== false && !lockedOrder.stockRestored) {
      const restockRes = await restoreStockAtomically(lockedOrder.items || []);
      stockRestoredNow = true;
      restockedUnits = restockRes.restoredCount || 0;
    }

    const finalOrder = await Order.findByIdAndUpdate(
      orderId,
      {
        $set: {
          refundStatus: finalRefundStatus,
          refundId: finalRefundId,
          ...(stockRestoredNow
            ? { stockRestored: true, stockRestoredAt: new Date() }
            : {}),
        },
      },
      { new: true }
    );

    const io = req.app.get('io');
    if (io && finalOrder) {
      io.to(String(finalOrder._id)).emit('status-update', 'CANCELLED');
    }

    if (finalOrder?.customerEmail) {
      sendOrderEmail({
        type: 'CANCELLED',
        toEmail: finalOrder.customerEmail,
        orderId: finalOrder._id,
        customerName: finalOrder.customerName,
        items: finalOrder.items,
        totalAmount: refundAmount,
        discountAmount: finalOrder.discountAmount,
        couponCode: finalOrder.couponCode,
        deliveryFee: finalOrder.deliveryFee,
        deliveryAddress: finalOrder.deliveryAddress,
        refundMethod: finalOrder.refundMethod,
        refundStatus: finalOrder.refundStatus,
        refundAmount: finalOrder.refundAmount,
        refundId: finalOrder.refundId,
        cancelReason: finalOrder.cancelReason,
      }).catch((err) => console.error('Order cancelled email error:', err));
    }

    res.status(200).json({
      message: isUnpaidCOD
        ? 'COD order cancelled! No payment was charged.'
        : effectiveRefundMethod === 'WALLET'
        ? `Order cancelled! ₹${refundAmount} credited to your Zippy Wallet.`
        : `Order cancelled! ₹${refundAmount} refund initiated to your original payment method.`,
      order: finalOrder,
      walletBalance: updatedWalletBalance,
      walletRefundedAmount,
      razorpayRefundedAmount,
      restockedUnits,
    });
  } catch (error) {
    console.error('Order cancel error:', error);
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.get('/rider/available', async (req, res) => {
  try {
    const orders = await Order.find({
      status: { $in: ['PACKING', 'DISPATCHED'] },
      $or: [{ riderId: '' }, { riderId: null }, { riderId: { $exists: false } }],
    })
      .select('-deliveryOtpEnc -deliveryOtpHash -deliveryOtpSalt')
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Failed to load available deliveries', error: error.message });
  }
});

router.get('/rider/:riderId', async (req, res) => {
  try {
    const riderId = String(req.params.riderId || '').trim();
    if (!riderId) return res.status(200).json([]);

    const orders = await Order.find({ riderId })
      .select('-deliveryOtpEnc -deliveryOtpHash -deliveryOtpSalt')
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Failed to load rider orders', error: error.message });
  }
});

router.patch('/:id/accept-delivery', async (req, res) => {
  try {
    const { riderId, riderName = 'Zippy Rider', riderPhone = '' } = req.body || {};
    if (!riderId) {
      return res.status(400).json({ message: 'Rider ID is required' });
    }

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: req.params.id,
        status: { $in: ['PACKING', 'DISPATCHED'] },
        $or: [{ riderId: '' }, { riderId: null }, { riderId: { $exists: false } }],
      },
      {
        $set: {
          riderId: String(riderId),
          riderName: String(riderName || 'Zippy Rider').trim(),
          riderPhone: String(riderPhone || '').trim(),
          acceptedAt: new Date(),
        },
      },
      { new: true }
    );

    if (!updatedOrder) {
      return res.status(409).json({
        message: 'This delivery was already accepted by another rider or cancelled.',
      });
    }

    res.status(200).json({ message: 'Delivery accepted!', order: updatedOrder });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.patch('/:id/rider-pickup', async (req, res) => {
  try {
    const { riderId } = req.body || {};
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (order.status === 'CANCELLED') {
      return res.status(400).json({ message: 'Order was cancelled by customer' });
    }
    if (riderId && order.riderId && String(order.riderId) !== String(riderId)) {
      return res.status(403).json({ message: 'Order is assigned to another rider' });
    }

    const updatedOrder = await Order.findByIdAndUpdate(
      req.params.id,
      { $set: { status: 'DISPATCHED', pickedUpAt: new Date() } },
      { new: true }
    );

    const io = req.app.get('io');
    if (io && updatedOrder) {
      io.to(String(updatedOrder._id)).emit('status-update', 'DISPATCHED');
    }

    res.status(200).json({ message: 'Order picked up & out for delivery!', order: updatedOrder });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.patch('/:id/rider-location', async (req, res) => {
  try {
    const { lat, lng } = req.body || {};
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      return res.status(400).json({ message: 'Valid lat and lng are required' });
    }

    const updatedOrder = await Order.findByIdAndUpdate(
      req.params.id,
      { $set: { riderLat: lat, riderLng: lng } },
      { new: true }
    );

    if (!updatedOrder) return res.status(404).json({ message: 'Order not found' });

    const io = req.app.get('io');
    if (io) {
      io.to(String(updatedOrder._id)).emit('rider-location', { lat, lng });
    }

    res.status(200).json({ ok: true, lat, lng });
  } catch (error) {
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

router.patch('/:id/verify-delivery-otp', async (req, res) => {
  try {
    const { otp = '', riderId = '', collectedBy = 'Zippy Rider' } = req.body || {};
    const cleanOtp = String(otp || '').trim();

    if (!/^\d{4}$/.test(cleanOtp)) {
      return res.status(400).json({ message: 'Please enter a valid 4-digit delivery PIN.' });
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    if (order.status === 'CANCELLED') {
      return res.status(400).json({ message: 'Cannot deliver a cancelled order.' });
    }
    if (order.status === 'DELIVERED') {
      return res.status(200).json({
        message: 'Order already delivered.',
        order: stripOtpSecrets(order),
      });
    }
    if (riderId && order.riderId && String(order.riderId) !== String(riderId)) {
      return res.status(403).json({ message: 'This order is assigned to another rider.' });
    }

    const maxAttempts = 5;
    if (Number(order.deliveryOtpAttempts || 0) >= maxAttempts) {
      return res.status(429).json({
        message: 'Maximum OTP attempts reached. Please contact Zippy Support.',
      });
    }

    const isValid = verifyOtpHash(cleanOtp, order.deliveryOtpHash, order.deliveryOtpSalt);
    if (!isValid) {
      const nextAttempts = Number(order.deliveryOtpAttempts || 0) + 1;
      await Order.findByIdAndUpdate(req.params.id, {
        $set: { deliveryOtpAttempts: nextAttempts },
      });
      const left = Math.max(0, maxAttempts - nextAttempts);
      return res.status(400).json({
        message:
          left > 0
            ? `Incorrect PIN. ${left} attempt(s) remaining.`
            : 'Incorrect PIN. Maximum attempts reached.',
      });
    }

    const now = new Date();
    const isCodUnpaid = order.paymentMethod === 'COD' && order.paymentStatus !== 'PAID';

    const updateFields = {
      status: 'DELIVERED',
      deliveredAt: now,
      deliveryOtpVerified: true,
      deliveryOtpVerifiedAt: now,
      ...(isCodUnpaid
        ? {
            paymentStatus: 'PAID',
            cashCollectedAt: now,
            cashCollectedBy: String(collectedBy || 'Zippy Rider').trim(),
          }
        : {}),
    };

    const updatedOrder = await Order.findByIdAndUpdate(
      req.params.id,
      { $set: updateFields },
      { new: true, runValidators: true }
    );

    const io = req.app.get('io');
    if (io && updatedOrder) {
      io.to(String(updatedOrder._id)).emit('status-update', 'DELIVERED');
    }

    if (updatedOrder?.customerEmail) {
      sendOrderEmail({
        type: 'DELIVERED',
        toEmail: updatedOrder.customerEmail,
        orderId: updatedOrder._id,
        customerName: updatedOrder.customerName,
        items: updatedOrder.items,
        totalAmount: updatedOrder.totalAmount + Number(updatedOrder.codFee || 0),
        discountAmount: updatedOrder.discountAmount,
        couponCode: updatedOrder.couponCode,
        deliveryFee: updatedOrder.deliveryFee,
        deliveryAddress: updatedOrder.deliveryAddress,
      }).catch((err) => console.error('OTP delivered email error:', err));
    }

    res.status(200).json({
      message: isCodUnpaid
        ? 'PIN verified & COD cash confirmed! Order Delivered.'
        : 'PIN verified! Order Delivered.',
      order: stripOtpSecrets(updatedOrder),
    });
  } catch (error) {
    console.error('Verify delivery OTP error:', error);
    res.status(500).json({ message: 'Server Error', error: error.message });
  }
});

module.exports = router;