/**
 * Shared-password gate for a hosted Control Tower (pure).
 *
 * The demo has no user accounts, and its API accepts any actor name on a
 * decision — so on a public URL, anyone who found it could trigger
 * incidents or approve them. When AOP_DEMO_PASSWORD is set, every request
 * must carry HTTP Basic credentials; the browser prompts once and then
 * reuses them for the page, its API calls, and the live event stream.
 *
 * A few paths stay open: the host's health probe can't send credentials,
 * and Slack can't either — the Slack routes are instead protected by
 * Slack's request signature (see slack/verify-signature.ts).
 *
 * This module is pure: header in, verdict out. The server wires it in.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export interface BasicAuthCredentials {
  user: string;
  password: string;
}

export const DEFAULT_DEMO_USER = "demo";

export const BASIC_AUTH_CHALLENGE = 'Basic realm="AOP Control Tower", charset="UTF-8"';

export const UNGATED_PATHS: readonly string[] = ["/healthz", "/slack/events", "/slack/interactions"];

/** The gate is on only when a password is configured; unset or blank leaves the server open (local dev). */
export function credentialsFromEnv(env: Record<string, string | undefined>): BasicAuthCredentials | undefined {
  const password = env.AOP_DEMO_PASSWORD;
  if (!password || password.trim() === "") {
    return undefined;
  }
  return { user: env.AOP_DEMO_USER?.trim() || DEFAULT_DEMO_USER, password };
}

export function isUngatedPath(url: string): boolean {
  return UNGATED_PATHS.includes(url.split("?")[0]!);
}

export function isAuthorized(authorizationHeader: string | undefined, expected: BasicAuthCredentials): boolean {
  if (!authorizationHeader) {
    return false;
  }
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(authorizationHeader.trim());
  if (!match) {
    return false;
  }
  const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) {
    return false;
  }
  const userOk = constantTimeEqual(decoded.slice(0, separator), expected.user);
  const passwordOk = constantTimeEqual(decoded.slice(separator + 1), expected.password);
  return userOk && passwordOk;
}

// Hashing first gives equal-length inputs, so the comparison time reveals
// neither the length nor the content of the configured credentials.
function constantTimeEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(sha256(actual), sha256(expected));
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}
