const express = require('express');
const router = express.Router();
const Ticket = require('../models/Ticket');

// Format ticket consistently for both Web and Mobile UI
function formatTicket(doc) {
  const obj = doc.toObject ? doc.toObject() : doc;
  return {
    ...obj,
    id: obj.ticketId || String(obj._id),
  };
}

// 1. CUSTOMER: Create a new support ticket (Web & Mobile)
router.post('/', async (req, res) => {
  try {
    const {
      userId = '',
      name = '',
      contact = '',
      orderId = '',
      category = 'Order & Delivery',
      priority = 'Normal',
      message = '',
      source = 'MOBILE',
    } = req.body;

    if (!String(name).trim() || !String(contact).trim() || !String(message).trim()) {
      return res.status(400).json({
        message: 'Name, contact, and issue description are required.',
      });
    }

    const validPriorities = ['Normal', 'High', 'Urgent'];
    const cleanPriority = validPriorities.includes(priority) ? priority : 'Normal';
    const cleanSource = String(source).toUpperCase() === 'WEB' ? 'WEB' : 'MOBILE';
    const ticketId = `ZPY-${Math.floor(100000 + Math.random() * 900000)}`;

    const ticket = await Ticket.create({
      ticketId,
      userId: String(userId || '').trim(),
      name: String(name).trim(),
      contact: String(contact).trim(),
      orderId: String(orderId || '').trim(),
      category: String(category || 'Order & Delivery').trim(),
      priority: cleanPriority,
      message: String(message).trim(),
      source: cleanSource,
      status: 'OPEN',
    });

    res.status(201).json(formatTicket(ticket));
  } catch (error) {
    console.error('Create ticket error:', error);
    res.status(500).json({
      message: 'Failed to create support ticket',
      error: error.message,
    });
  }
});

// 2. CUSTOMER: Get tickets for a specific user (matches userId OR email/phone contact)
router.get('/user/:userId', async (req, res) => {
  try {
    const uid = String(req.params.userId || '').trim();
    const contact = String(req.query.contact || '').trim();

    const orFilters = [];
    if (uid && uid !== 'guest') orFilters.push({ userId: uid });
    if (contact) orFilters.push({ contact });

    if (orFilters.length === 0) {
      return res.status(200).json([]);
    }

    const tickets = await Ticket.find({ $or: orFilters })
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json(tickets.map(formatTicket));
  } catch (error) {
    console.error('Fetch user tickets error:', error);
    res.status(500).json({
      message: 'Failed to load support tickets',
      error: error.message,
    });
  }
});

// 3. ADMIN: Get all support tickets across Web & Mobile
router.get('/all', async (req, res) => {
  try {
    const statusFilter = String(req.query.status || '').trim().toUpperCase();
    const query = ['OPEN', 'IN_PROGRESS', 'RESOLVED'].includes(statusFilter)
      ? { status: statusFilter }
      : {};

    const tickets = await Ticket.find(query).sort({ createdAt: -1 }).lean();
    res.status(200).json(tickets.map(formatTicket));
  } catch (error) {
    console.error('Fetch all tickets error:', error);
    res.status(500).json({
      message: 'Failed to load all tickets',
      error: error.message,
    });
  }
});

// 4. CUSTOMER / ADMIN: Update ticket status or add an Admin reply
// Accepts either MongoDB _id or ticketId (e.g. ZPY-123456)
router.patch('/:id', async (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const filter = /^[a-fA-F0-9]{24}$/.test(rawId)
      ? { _id: rawId }
      : { ticketId: rawId };

    const ticket = await Ticket.findOne(filter);
    if (!ticket) {
      return res.status(404).json({ message: 'Ticket not found' });
    }

    if (req.body.status !== undefined) {
      const nextStatus = String(req.body.status).trim().toUpperCase();
      if (['OPEN', 'IN_PROGRESS', 'RESOLVED'].includes(nextStatus)) {
        ticket.status = nextStatus;
      }
    }

    if (req.body.adminReply !== undefined) {
      ticket.adminReply = String(req.body.adminReply).trim();
      ticket.repliedAt = ticket.adminReply ? new Date() : null;
    }

    await ticket.save();
    res.status(200).json(formatTicket(ticket));
  } catch (error) {
    console.error('Update ticket error:', error);
    res.status(500).json({
      message: 'Failed to update ticket',
      error: error.message,
    });
  }
});

// 5. CUSTOMER / ADMIN: Delete a ticket
router.delete('/:id', async (req, res) => {
  try {
    const rawId = String(req.params.id || '').trim();
    const filter = /^[a-fA-F0-9]{24}$/.test(rawId)
      ? { _id: rawId }
      : { ticketId: rawId };

    const deleted = await Ticket.findOneAndDelete(filter);
    if (!deleted) {
      return res.status(404).json({ message: 'Ticket not found' });
    }

    res.status(200).json({ success: true, id: deleted.ticketId });
  } catch (error) {
    console.error('Delete ticket error:', error);
    res.status(500).json({
      message: 'Failed to delete ticket',
      error: error.message,
    });
  }
});

module.exports = router;