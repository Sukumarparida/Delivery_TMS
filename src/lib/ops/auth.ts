import crypto from "node:crypto";
import { verifySharedSecret } from "@/lib/security/auth";

export const OPS_COOKIE_NAME = "ndr_ops_session";
export const OPS_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

function getSigningKey(env: NodeJS.ProcessEnv): string | null {
  const opsKey = env.OPS_API_KEY?.trim();
  if (!opsKey) return null;
  const salt = env.PHONE_HASH_SECRET?.trim() || "ops-session-salt";
  return crypto
    .createHmac("sha256", salt)
    .update(`ops-session:${opsKey}`)
    .digest("hex");
}

/**
 * Mints a signed session token (expiresAtMs.signature) for the ops HttpOnly cookie.
 * Never embeds or exposes OPS_API_KEY.
 */
export function createOpsSessionToken(
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): string | null {
  const signingKey = getSigningKey(env);
  if (!signingKey) return null;
  const expiresAtMs = nowMs + OPS_SESSION_TTL_SECONDS * 1000;
  const payload = `${expiresAtMs}`;
  const sig = crypto
    .createHmac("sha256", signingKey)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOpsSessionToken(
  token: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): boolean {
  if (!token) return false;
  const signingKey = getSigningKey(env);
  if (!signingKey) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [expiresStr, providedSig] = parts as [string, string];
  const expiresAtMs = Number(expiresStr);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return false;

  const expectedSig = crypto
    .createHmac("sha256", signingKey)
    .update(expiresStr)
    .digest("base64url");

  return verifySharedSecret(providedSig, expectedSig);
}

export function verifyOpsPassword(
  password: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return verifySharedSecret(password, env.OPS_API_KEY);
}

function parseCookieValue(
  cookieHeader: string | null,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  const segments = cookieHeader.split(";");
  for (const segment of segments) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex < 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(segment.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

/**
 * Authorizes an incoming ops API request via either:
 * 1. Signed HttpOnly session cookie (browser console)
 * 2. Authorization: Bearer <OPS_API_KEY> or x-ops-key header (scripts/automation)
 */
export function isOpsRequestAuthorized(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): boolean {
  const auth = request.headers.get("authorization");
  if (auth) {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1] && verifyOpsPassword(match[1], env)) {
      return true;
    }
  }

  const headerKey = request.headers.get("x-ops-key");
  if (headerKey && verifyOpsPassword(headerKey, env)) {
    return true;
  }

  const cookieToken = parseCookieValue(
    request.headers.get("cookie"),
    OPS_COOKIE_NAME,
  );
  return verifyOpsSessionToken(cookieToken, env, nowMs);
}

export function buildOpsCookieHeader(
  token: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const isProd = env.NODE_ENV === "production";
  const parts = [
    `${OPS_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${OPS_SESSION_TTL_SECONDS}`,
  ];
  if (isProd) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearOpsCookieHeader(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const isProd = env.NODE_ENV === "production";
  const parts = [
    `${OPS_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isProd) parts.push("Secure");
  return parts.join("; ");
}
