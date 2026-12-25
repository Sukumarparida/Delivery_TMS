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

function deriveAesKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret).digest();
}

/**
 * Encrypts sensitive per-conversation secrets (e.g. eval TMS API key) using AES-256-GCM.
 * Returns base64-encoded iv:tag:ciphertext. Never logs plaintext.
 */
export function encryptSecret(plaintext: string, secret: string): string {
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

/**
 * Decrypts a value created by encryptSecret.
 */
export function decryptSecret(payload: string, secret: string): string {
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted secret format");
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = deriveAesKey(secret);
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}
