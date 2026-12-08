const express = require('express');
const router = express.Router();
const Address = require('../models/Address');

// API 1: Fetch all saved addresses for a specific user
router.get('/:userId', async (req, res) => {
  try {
    const addresses = await Address.find({ userId: req.params.userId }).sort({ createdAt: -1 });
    res.status(200).json(addresses);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to load addresses", error: error.message });
  }
});

// API 2: Save a new delivery address
router.post('/', async (req, res) => {
  try {
    const {
      userId,
      label,
      fullName,
      phone,
      houseNo,
      area,
      landmark,
      city,
      pincode,
      lat,
      lng
    } = req.body;

    const newAddress = new Address({
      userId,
      label: label || 'Home',
      fullName,
      phone,
      houseNo,
      area,
      landmark: landmark || '',
      city,
      pincode,
      lat: lat ?? null,
      lng: lng ?? null
    });

    const savedAddress = await newAddress.save();
    res.status(201).json(savedAddress);
  } catch (error) {
    console.error(error);
    res.status(400).json({ message: "Failed to save address", error: error.message });
  }
});

// API 3: Delete a saved address
router.delete('/:id', async (req, res) => {
  try {
    await Address.findByIdAndDelete(req.params.id);
    res.status(200).json({ message: "Address deleted successfully" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to delete address", error: error.message });
  }
});

module.exports = router;