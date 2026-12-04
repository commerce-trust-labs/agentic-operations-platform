/**
 * Compact HMAC-signed tokens for the session cookie, the OAuth state cookie
 * and the emailed sign-in link: `base64url(json).base64url(hmac)`. The
 * payload is readable by whoever holds the token (it carries no secrets);
 * the signature makes it tamper-proof. Every token names a purpose and an
 * expiry, and a token is never accepted for a different purpose.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface TokenPayload {
  purpose: string;
  /** Expiry, epoch milliseconds. */
  exp: number;
  [key: string]: unknown;
}

function mac(body: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(body).digest();
}

export function signToken(payload: TokenPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${mac(body, secret).toString("base64url")}`;
}

export function verifyToken(token: unknown, secret: string, purpose: string, nowMs: number): TokenPayload | undefined {
  if (typeof token !== "string" || token.length > 4096) return undefined;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return undefined;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = mac(body, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof payload !== "object" || payload === null) return undefined;
  const p = payload as TokenPayload;
  if (p.purpose !== purpose || typeof p.exp !== "number" || p.exp <= nowMs) return undefined;
  return p;
}

/** A random URL-safe id (default 16 bytes = 128 bits). */
export function randomId(bytes = 16): string {
  return randomBytes(bytes).toString("base64url");
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}
