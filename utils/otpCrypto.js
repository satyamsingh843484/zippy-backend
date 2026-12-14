const crypto = require('crypto');

const getSecretKey = () => {
  const raw = process.env.OTP_ENCRYPTION_KEY || process.env.RAZORPAY_KEY_SECRET || 'zippy-default-otp-secret-key-2026';
  return crypto.createHash('sha256').update(String(raw)).digest();
};

const generateDeliveryOtp = () => {
  return String(crypto.randomInt(1000, 10000));
};

const encryptOtp = (otp) => {
  const key = getSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(otp), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
};

const decryptOtp = (payload) => {
  if (!payload || typeof payload !== 'string') return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const key = getSecretKey();
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
};

const hashOtp = (otp, orderSalt = '') => {
  const key = getSecretKey();
  return crypto
    .createHmac('sha256', key)
    .update(`${String(orderSalt)}:${String(otp)}`)
    .digest('hex');
};

const verifyOtpHash = (inputOtp, storedHash, orderSalt = '') => {
  if (!inputOtp || !storedHash) return false;
  const computed = hashOtp(inputOtp, orderSalt);
  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

module.exports = {
  generateDeliveryOtp,
  encryptOtp,
  decryptOtp,
  hashOtp,
  verifyOtpHash,
};