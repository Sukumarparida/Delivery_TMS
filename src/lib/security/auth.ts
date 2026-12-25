import crypto from "node:crypto";

/**
 * Constant-time comparison of an incoming secret against an expected secret.
 * Returns false if either is missing or empty.
 */
export function verifySharedSecret(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided.trim(), "utf8");
  const b = Buffer.from(expected.trim(), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Extracts a bearer token or custom header secret from an HTTP Request.
 */
export function extractRequestSecret(
  request: Request,
  options?: { allowQueryParam?: string },
): string | null {
  const auth = request.headers.get("authorization");
  if (auth) {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }

  const cronHeader = request.headers.get("x-cron-secret");
  if (cronHeader) return cronHeader.trim();

  const webhookHeader = request.headers.get("x-webhook-secret");
  if (webhookHeader) return webhookHeader.trim();

  if (options?.allowQueryParam) {
    try {
      const url = new URL(request.url);
      const q = url.searchParams.get(options.allowQueryParam);
      if (q) return q.trim();
    } catch {
      return null;
    }
  }

  return null;
}
