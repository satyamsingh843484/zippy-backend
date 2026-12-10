const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

const STATUS_META = {
  PLACED: {
    badge: 'ORDER CONFIRMED',
    badgeBg: '#eef4ff',
    badgeColor: '#0b5cff',
    headline: 'Thanks for your order!',
    subtext: 'Your Zippy partner store has received your order and is getting it ready.',
    subjectPrefix: 'Order Confirmed',
  },
  PACKING: {
    badge: 'PACKING NOW',
    badgeBg: '#fef3c7',
    badgeColor: '#b45309',
    headline: 'Your items are being packed',
    subtext: 'Our store team is carefully sealing your order for express dispatch.',
    subjectPrefix: 'Packing Your Order',
  },
  DISPATCHED: {
    badge: 'OUT FOR DELIVERY',
    badgeBg: '#e0e7ff',
    badgeColor: '#4338ca',
    headline: 'Your rider is on the way!',
    subtext: 'Your Zippy delivery partner has picked up your order and is heading to your doorstep.',
    subjectPrefix: 'Out for Delivery',
  },
  DELIVERED: {
    badge: 'DELIVERED',
    badgeBg: '#ecfdf5',
    badgeColor: '#047857',
    headline: 'Order delivered!',
    subtext: 'Hope you enjoy your order. Thank you for shopping with Zippy.',
    subjectPrefix: 'Order Delivered',
  },
  CANCELLED: {
    badge: 'ORDER CANCELLED',
    badgeBg: '#fef2f2',
    badgeColor: '#dc2626',
    headline: 'Your order has been cancelled',
    subtext: 'We have cancelled your order as requested. Your refund details are below.',
    subjectPrefix: 'Order Cancelled & Refund Update',
  },
};

const formatOrderTag = (orderId) =>
  `ZIP-${String(orderId || Date.now()).slice(-6).toUpperCase()}`;

function buildOrderEmailHtml({
  type = 'PLACED',
  orderId,
  customerName = 'Customer',
  items = [],
  totalAmount = 0,
  discountAmount = 0,
  couponCode = '',
  deliveryFee = 0,
  deliveryAddress = {},
  refundMethod = '',
  refundStatus = '',
  refundAmount = 0,
  refundId = '',
  cancelReason = '',
}) {
  const meta = STATUS_META[type] || STATUS_META.PLACED;
  const orderTag = formatOrderTag(orderId);

  const itemsRows = (items || [])
    .map((item) => {
      const qty = Number(item.quantity || 1);
      const lineTotal = (Number(item.price || 0) * qty).toFixed(0);
      return `
        <tr>
          <td style="padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13px;color:#0f172a;font-weight:600;">
            ${item.title || 'Item'} <span style="color:#64748b;font-weight:500;">× ${qty}</span>
          </td>
          <td align="right" style="padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13px;color:#0f172a;font-weight:700;">
            ₹${lineTotal}
          </td>
        </tr>`;
    })
    .join('');

  const addressLine = [
    deliveryAddress?.houseNo,
    deliveryAddress?.area,
    deliveryAddress?.city,
    deliveryAddress?.pincode,
  ]
    .filter(Boolean)
    .join(', ');

  const refundDestinationText =
    refundMethod === 'WALLET'
      ? 'Zippy Wallet (Credited Instantly)'
      : 'Original Payment Method (5–7 working days via bank)';

  const refundBlock =
    type === 'CANCELLED' && Number(refundAmount) > 0
      ? `
        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:14px;padding:14px 16px;margin-bottom:16px;">
          <div style="font-size:12px;font-weight:800;color:#15803d;letter-spacing:0.04em;margin-bottom:8px;">
            REFUND ${refundStatus === 'COMPLETED' ? 'COMPLETED' : 'INITIATED'}
          </div>
          <div style="font-size:13px;color:#14532d;margin-bottom:4px;">
            <strong>Refund Amount:</strong> ₹${Number(refundAmount).toFixed(0)}
          </div>
          <div style="font-size:13px;color:#14532d;margin-bottom:4px;">
            <strong>Destination:</strong> ${refundDestinationText}
          </div>
          ${
            refundId
              ? `<div style="font-size:12px;color:#166534;"><strong>Reference ID:</strong> ${refundId}</div>`
              : ''
          }
          ${
            cancelReason
              ? `<div style="font-size:12px;color:#475569;margin-top:6px;"><strong>Reason:</strong> ${cancelReason}</div>`
              : ''
          }
        </div>`
      : '';

  return `
    <div style="background:#f4f7ff;padding:28px 14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #e2e8f0;">
        <div style="background:linear-gradient(135deg,#0b5cff,#1d4ed8);padding:22px 24px;color:#ffffff;">
          <div style="font-size:20px;font-weight:900;letter-spacing:-0.02em;">⚡ Zippy</div>
          <div style="font-size:12px;opacity:0.85;margin-top:4px;">Order #${orderTag}</div>
        </div>

        <div style="padding:24px;">
          <span style="display:inline-block;background:${meta.badgeBg};color:${meta.badgeColor};font-size:11px;font-weight:800;letter-spacing:0.08em;padding:5px 10px;border-radius:999px;">
            ${meta.badge}
          </span>

          <h2 style="margin:14px 0 6px;font-size:20px;color:#0f172a;font-weight:800;">
            ${meta.headline}
          </h2>
          <p style="margin:0 0 18px;font-size:13px;line-height:1.5;color:#475569;">
            Hi ${customerName}, ${meta.subtext}
          </p>

          ${refundBlock}

          ${
            itemsRows
              ? `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:14px;">
                  ${itemsRows}
                </table>`
              : ''
          }

          <div style="background:#f8faff;border:1px solid #e2e8f0;border-radius:14px;padding:14px 16px;">
            ${
              discountAmount > 0
                ? `<div style="display:flex;justify-content:space-between;font-size:12px;color:#047857;font-weight:700;margin-bottom:6px;">
                    <span>Coupon${couponCode ? ` (${couponCode})` : ''}</span>
                    <span>-₹${Number(discountAmount).toFixed(0)}</span>
                  </div>`
                : ''
            }
            <div style="display:flex;justify-content:space-between;font-size:12px;color:#475569;margin-bottom:6px;">
              <span>Delivery Fee</span>
              <span>${Number(deliveryFee) === 0 ? 'FREE' : `₹${Number(deliveryFee).toFixed(0)}`}</span>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:15px;color:#0f172a;font-weight:900;padding-top:8px;border-top:1px solid #e2e8f0;">
              <span>${type === 'CANCELLED' ? 'Order Total' : 'Total Paid'}</span>
              <span>₹${Number(totalAmount).toFixed(0)}</span>
            </div>
          </div>

          ${
            addressLine
              ? `<div style="margin-top:16px;font-size:12px;color:#475569;">
                  <strong style="color:#0f172a;">Delivering to:</strong> ${addressLine}
                </div>`
              : ''
          }
        </div>

        <div style="background:#f8fafc;padding:14px 24px;text-align:center;font-size:11px;color:#94a3b8;border-top:1px solid #f1f5f9;">
          Zippy Hyper-Local Express · Automated order notification
        </div>
      </div>
    </div>
  `;
}

async function sendOrderEmail(payload) {
  const apiKey = process.env.BREVO_API_KEY;
  const senderEmail = process.env.BREVO_SENDER_EMAIL;
  const toEmail = String(payload?.toEmail || '').trim();

  if (!apiKey || !senderEmail || !toEmail || !toEmail.includes('@')) {
    return;
  }

  const meta = STATUS_META[payload.type] || STATUS_META.PLACED;
  const orderTag = formatOrderTag(payload.orderId);

  const res = await fetch(BREVO_ENDPOINT, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify({
      sender: { name: 'Zippy Express', email: senderEmail },
      to: [{ email: toEmail, name: payload.customerName || 'Zippy Customer' }],
      subject: `${meta.subjectPrefix} — Order #${orderTag} | Zippy`,
      htmlContent: buildOrderEmailHtml(payload),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error(`Brevo email failed (${res.status}):`, errText);
  }
}

module.exports = { sendOrderEmail };