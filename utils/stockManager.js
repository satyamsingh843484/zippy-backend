const Product = require('../models/Product');

const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

/**
 * Aggregates requested quantities per valid MongoDB Product ID.
 * Legacy/custom items without a 24-char ObjectId are skipped safely.
 */
function aggregateItemQuantities(items = []) {
  const map = new Map();
  for (const item of items) {
    const rawId = String(item?.productId || item?._id || item?.id || '').trim();
    if (!OBJECT_ID_REGEX.test(rawId)) continue;
    const qty = Math.max(1, Math.round(Number(item?.quantity) || 1));
    const prev = map.get(rawId);
    if (prev) {
      prev.quantity += qty;
    } else {
      map.set(rawId, {
        productId: rawId,
        title: item?.title || 'Product',
        quantity: qty,
      });
    }
  }
  return Array.from(map.values());
}

/**
 * Ensures any older Product document missing `stock` or `inStock` (or null)
 * gets initialized before atomic `$gte` checks run.
 */
async function ensureStockFieldInitialized(productIds = []) {
  if (!productIds.length) return;

  await Product.updateMany(
    {
      _id: { $in: productIds },
      $or: [{ stock: { $exists: false } }, { stock: null }],
    },
    { $set: { stock: 25 } }
  );

  await Product.updateMany(
    {
      _id: { $in: productIds },
      $or: [{ inStock: { $exists: false } }, { inStock: null }],
    },
    { $set: { inStock: true } }
  );
}

/**
 * Atomically decrements stock for all items in an order.
 * If ANY item lacks sufficient stock or is out of stock, rolls back all earlier
 * decrements in this batch so inventory stays 100% consistent.
 */
async function reserveStockAtomically(items = []) {
  const aggregated = aggregateItemQuantities(items);
  if (aggregated.length === 0) {
    return { ok: true, reserved: [] };
  }

  const ids = aggregated.map((entry) => entry.productId);
  await ensureStockFieldInitialized(ids);

  const reserved = [];

  for (const entry of aggregated) {
    // Conditional atomic decrement: succeeds if not explicitly out of stock AND stock >= qty
    const updated = await Product.findOneAndUpdate(
      {
        _id: entry.productId,
        inStock: { $ne: false },
        stock: { $gte: entry.quantity },
      },
      {
        $inc: { stock: -entry.quantity },
      },
      { new: true }
    );

    if (!updated) {
      // Roll back every product already decremented in this order
      if (reserved.length > 0) {
        await restoreStockAtomically(reserved);
      }

      const currentDoc = await Product.findById(entry.productId).lean();
      if (!currentDoc) {
        return {
          ok: false,
          status: 404,
          message: `"${entry.title}" is no longer available in the store.`,
        };
      }

      const remaining =
        currentDoc.inStock === false ? 0 : Math.max(0, Number(currentDoc.stock ?? 0));

      return {
        ok: false,
        status: 409,
        message:
          remaining <= 0
            ? `"${currentDoc.title}" just went out of stock. Please remove it from your cart.`
            : `Only ${remaining} unit${remaining === 1 ? '' : 's'} left of "${currentDoc.title}". Please lower the quantity.`,
        failedItem: {
          productId: entry.productId,
          title: currentDoc.title,
          availableStock: remaining,
          requestedQuantity: entry.quantity,
        },
      };
    }

    // If stock hit 0, atomically mark Out of Stock (only if stock is STILL <= 0)
    if (Number(updated.stock) <= 0) {
      await Product.updateOne(
        { _id: entry.productId, stock: { $lte: 0 } },
        { $set: { inStock: false, stock: 0 } }
      );
    }

    reserved.push({
      productId: entry.productId,
      title: updated.title || entry.title,
      quantity: entry.quantity,
    });
  }

  return { ok: true, reserved };
}

/**
 * Atomically restores stock (used for cancellation auto-restock & failed-order rollbacks).
 * Automatically sets `inStock: true` once stock becomes > 0.
 */
async function restoreStockAtomically(items = []) {
  const aggregated = aggregateItemQuantities(items);
  if (aggregated.length === 0) return { restoredCount: 0 };

  const ids = aggregated.map((entry) => entry.productId);
  await ensureStockFieldInitialized(ids);

  let restoredCount = 0;

  for (const entry of aggregated) {
    try {
      const updated = await Product.findOneAndUpdate(
        { _id: entry.productId },
        {
          $inc: { stock: entry.quantity },
          $set: { inStock: true },
        },
        { new: true }
      );
      if (updated) restoredCount += entry.quantity;
    } catch (err) {
      console.error(`Failed to restore stock for ${entry.productId}:`, err.message);
    }
  }

  return { restoredCount };
}

module.exports = {
  aggregateItemQuantities,
  reserveStockAtomically,
  restoreStockAtomically,
};