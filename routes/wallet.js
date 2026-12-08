const express = require('express');
const router = express.Router();
const Wallet = require('../models/Wallet');

// API 1: Get user's wallet balance & transactions
router.get('/:userId', async (req, res) => {
  try {
    let wallet = await Wallet.findOne({ userId: req.params.userId });
    if (!wallet) {
      wallet = await Wallet.create({
        userId: req.params.userId,
        balance: 0,
        transactions: [],
      });
    }
    const sortedTx = [...wallet.transactions].sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    res.status(200).json({ balance: wallet.balance, transactions: sortedTx });
  } catch (err) {
    res.status(500).json({ message: 'Failed to load wallet', error: err.message });
  }
});

// API 2: Add money to wallet (after Razorpay payment)
router.post('/add', async (req, res) => {
  try {
    const { userId, amount, paymentId } = req.body;
    const creditAmt = Number(amount);
    if (!userId || !creditAmt || creditAmt <= 0) {
      return res.status(400).json({ message: 'Invalid top-up amount' });
    }

    const updated = await Wallet.findOneAndUpdate(
      { userId },
      {
        $inc: { balance: creditAmt },
        $push: {
          transactions: {
            type: 'CREDIT',
            amount: creditAmt,
            title: 'Added to Zippy Wallet',
            referenceId: paymentId || '',
            createdAt: new Date(),
          },
        },
      },
      { new: true, upsert: true }
    );

    const sortedTx = [...updated.transactions].sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    res.status(200).json({ balance: updated.balance, transactions: sortedTx });
  } catch (err) {
    res.status(500).json({ message: 'Failed to add money', error: err.message });
  }
});

// API 3: Debit money from wallet during checkout
router.post('/debit', async (req, res) => {
  try {
    const { userId, amount, orderNote } = req.body;
    const debitAmt = Number(amount);
    if (!userId || !debitAmt || debitAmt <= 0) {
      return res.status(400).json({ message: 'Invalid debit amount' });
    }

    const updated = await Wallet.findOneAndUpdate(
      { userId, balance: { $gte: debitAmt } },
      {
        $inc: { balance: -debitAmt },
        $push: {
          transactions: {
            type: 'DEBIT',
            amount: debitAmt,
            title: orderNote || 'Paid for Zippy Order',
            createdAt: new Date(),
          },
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(400).json({ message: 'Insufficient wallet balance' });
    }

    const sortedTx = [...updated.transactions].sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    res.status(200).json({ balance: updated.balance, transactions: sortedTx });
  } catch (err) {
    res.status(500).json({ message: 'Wallet payment failed', error: err.message });
  }
});

module.exports = router;