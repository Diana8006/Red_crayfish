const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanString(value, maxLength = 255) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function isValidName(value) {
  const name = cleanString(value, 120);
  return name.length >= 2 && /^[\p{L}][\p{L}\p{M} .’'\-]{1,119}$/u.test(name);
}

function normalizeEmail(value) {
  const email = cleanString(value, 160).toLowerCase();
  return email.length <= 160 && EMAIL_RE.test(email) ? email : null;
}

function normalizeRussianPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8')) digits = digits.slice(1);
 
  if (!/^[3-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits)) return null;
  return `+7 (${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6, 8)}-${digits.slice(8, 10)}`;
}

function asPositiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

module.exports = { cleanString, isValidName, normalizeEmail, normalizeRussianPhone, asPositiveInteger };
