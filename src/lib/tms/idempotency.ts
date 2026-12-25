import crypto from "node:crypto";
import type { TmsWriteAction } from "@prisma/client";

/**
 * Deterministic JSON serialization with sorted object keys.
 * Ensures semantically identical payloads produce the exact same hash
 * regardless of property insertion order.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
    .join(",");
  return `{${body}}`;
}

/**
 * Derives a deterministic Idempotency-Key from awb + ndr_id + action + payload.
 * One logical TMS action always yields the same key across retries and restarts.
 */
export function deriveIdempotencyKey(params: {
  awb: string;
  ndrId: string;
  action: TmsWriteAction;
  payload: unknown;
}): string {
  const input = [
    params.awb.trim(),
    params.ndrId.trim(),
    params.action,
    canonicalizeJson(params.payload ?? {}),
  ].join("|");

  const digest = crypto.createHash("sha256").update(input).digest("hex");
  return `ndr_${digest.slice(0, 32)}`;
}

/**
 * One-way SHA-256 hash of a TMS API key for database rate-limit bucketing.
 * The raw API key must NEVER be stored in database rows or logs.
 */
export function hashApiKey(apiKey: string): string {
  return crypto.createHash("sha256").update(apiKey.trim()).digest("hex");
}
