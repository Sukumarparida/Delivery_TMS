import crypto from "node:crypto";

const INDIAN_PHONE_REGEX = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g;
const LONG_DIGIT_REGEX = /\b\d{10,12}\b/g;
const API_KEY_REGEX = /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,})\b/g;

/**
 * Produces a stable HMAC-SHA256 hash of a normalized phone number.
 * Used for global STOP / opt-out lookups without logging raw phone numbers.
 */
export function hashPhone(phone: string, secret: string): string {
  const digits = phone.replace(/\D/g, "");
  const normalized = digits.length > 10 ? digits.slice(-10) : digits;
  return crypto.createHmac("sha256", secret).update(normalized).digest("hex");
}

/**
 * Returns only the last 4 digits of a phone number for safe ops display.
 */
export function getPhoneLast4(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.slice(-4);
}

/**
 * Masks phone numbers and API key patterns from free text before logging
 * or sending anything to an LLM.
 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(API_KEY_REGEX, "[REDACTED_API_KEY]")
    .replace(INDIAN_PHONE_REGEX, "[REDACTED_PHONE]")
    .replace(LONG_DIGIT_REGEX, "[REDACTED_NUMBER]");
}
