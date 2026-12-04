/**
 * "Sign in with Google": the OAuth 2.0 authorization-code flow with OpenID
 * Connect. The ID token is taken straight from Google's token endpoint over
 * TLS, authenticated with our client secret, so per Google's guidance its
 * claims can be trusted without re-checking the JWT signature; we still
 * check issuer, audience, expiry and that Google verified the address.
 */
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export function googleAuthUrl(opts: { clientId: string; redirectUri: string; state: string; loginHint?: string | undefined }): string {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: opts.state,
    prompt: "select_account",
  });
  if (opts.loginHint) params.set("login_hint", opts.loginHint);
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export type IdTokenResult = { email: string } | { error: string };

/** Validate the ID token's claims and return the verified email. */
export function emailFromIdToken(idToken: unknown, clientId: string, nowMs: number): IdTokenResult {
  if (typeof idToken !== "string") return { error: "no_id_token" };
  const parts = idToken.split(".");
  if (parts.length !== 3) return { error: "malformed_id_token" };
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return { error: "malformed_id_token" };
  }
  if (typeof claims !== "object" || claims === null) return { error: "malformed_id_token" };
  if (!GOOGLE_ISSUERS.has(String(claims.iss))) return { error: "wrong_issuer" };
  const aud = claims.aud;
  if (!(aud === clientId || (Array.isArray(aud) && aud.includes(clientId)))) return { error: "wrong_audience" };
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) return { error: "expired_id_token" };
  if (claims.email_verified !== true && claims.email_verified !== "true") return { error: "email_not_verified" };
  if (typeof claims.email !== "string" || !claims.email) return { error: "no_email" };
  return { email: claims.email.toLowerCase() };
}

export async function exchangeGoogleCode(opts: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl: FetchLike;
  nowMs: number;
}): Promise<IdTokenResult> {
  let res;
  try {
    res = await opts.fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: opts.code,
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
        redirect_uri: opts.redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });
  } catch {
    return { error: "token_endpoint_unreachable" };
  }
  if (!res.ok) return { error: `token_exchange_failed_${res.status}` };
  const body = (await res.json().catch(() => ({}))) as { id_token?: unknown };
  return emailFromIdToken(body.id_token, opts.clientId, opts.nowMs);
}
