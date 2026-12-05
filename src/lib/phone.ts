/**
 * Phone number handling. Numbers are stored in E.164 form ("+919876543210").
 * CareCircle is built for Indian families, so a bare 10-digit mobile number
 * starting with 6–9 is treated as Indian (+91).
 */

const E164 = /^\+[1-9]\d{7,14}$/;
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/** Normalises user input to E.164, or returns null if it isn't a plausible phone number. */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/[^\d]/g, "");
  if (!hasPlus) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith("0") && INDIAN_MOBILE.test(digits.slice(1))) digits = `91${digits.slice(1)}`;
    else if (INDIAN_MOBILE.test(digits)) digits = `91${digits}`;
  }
  const candidate = `+${digits}`;
  return E164.test(candidate) ? candidate : null;
}

/** "+919876543210" → "+91 ••••• •3210" — enough to recognise, not enough to copy. */
export function maskPhone(phone: string): string {
  return phone.length <= 4 ? phone : `${phone.slice(0, 3)} ••••• •${phone.slice(-4)}`;
}
