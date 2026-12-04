import { describe, it, expect, vi } from "vitest";
import { isAllowed, isAllowlistEmpty, normalizeEmail, parseAllowlist } from "./allowlist.js";
import { randomId, safeEqual, signToken, verifyToken } from "./signed-token.js";
import { RateLimiter } from "./rate-limit.js";
import { clearCookie, parseCookies, serializeCookie } from "./cookies.js";
import { ActivityLog, sanitizeLabel } from "./activity-log.js";
import { emailFromIdToken, exchangeGoogleCode, googleAuthUrl, GOOGLE_TOKEN_URL } from "./google-oidc.js";
import { resendSender, signInEmail, RESEND_URL } from "./email-sender.js";
import { authConfigFromEnv, describeAuth } from "./config.js";
import { activityPage, checkEmailPage, confirmLinkPage, loginPage, tooManyPage } from "./pages.js";

describe("allowlist", () => {
  const list = parseAllowlist(" Ana@Example.com, @homedepot.com;*@corp.io\nbad-entry @not_a_domain bob@x.org ");

  it("parses exact addresses and whole domains, case-insensitively, ignoring junk", () => {
    expect([...list.emails].sort()).toEqual(["ana@example.com", "bob@x.org"]);
    expect([...list.domains].sort()).toEqual(["corp.io", "homedepot.com"]);
  });

  it("CRITICAL: admits listed addresses and anyone at a listed domain", () => {
    expect(isAllowed("ANA@example.com ", list)).toBe(true);
    expect(isAllowed("someone@homedepot.com", list)).toBe(true);
    expect(isAllowed("x@corp.io", list)).toBe(true);
  });

  it("CRITICAL: refuses everyone else, including look-alike and sub-domains", () => {
    expect(isAllowed("eve@example.com", list)).toBe(false);
    expect(isAllowed("a@evil-homedepot.com", list)).toBe(false);
    expect(isAllowed("a@sub.homedepot.com", list)).toBe(false);
    expect(isAllowed("a@homedepot.com.evil.io", list)).toBe(false);
    expect(isAllowed("not an email", list)).toBe(false);
    expect(isAllowed(undefined, list)).toBe(false);
  });

  it("normalizes plausible addresses and rejects the rest", () => {
    expect(normalizeEmail("  A@B.CO ")).toBe("a@b.co");
    expect(normalizeEmail("a@b")).toBeUndefined();
    expect(normalizeEmail("a b@c.com")).toBeUndefined();
    expect(normalizeEmail(`${"a".repeat(250)}@b.com`)).toBeUndefined();
    expect(normalizeEmail(42)).toBeUndefined();
  });

  it("knows when it's empty", () => {
    expect(isAllowlistEmpty(parseAllowlist(undefined))).toBe(true);
    expect(isAllowlistEmpty(parseAllowlist("@x.com"))).toBe(false);
  });
});

describe("signed tokens", () => {
  const secret = "s".repeat(32);
  const token = signToken({ purpose: "session", email: "a@b.co", exp: 2_000 }, secret);

  it("CRITICAL: round-trips a valid token", () => {
    expect(verifyToken(token, secret, "session", 1_000)?.email).toBe("a@b.co");
  });

  it("CRITICAL: rejects tampering, the wrong secret, the wrong purpose and expiry", () => {
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ purpose: "session", email: "evil@b.co", exp: 2_000 })).toString("base64url");
    expect(verifyToken(`${forged}.${sig}`, secret, "session", 1_000)).toBeUndefined();
    expect(verifyToken(`${body}.${sig}x`, secret, "session", 1_000)).toBeUndefined();
    expect(verifyToken(token, "other-secret", "session", 1_000)).toBeUndefined();
    expect(verifyToken(token, secret, "email_link", 1_000)).toBeUndefined();
    expect(verifyToken(token, secret, "session", 2_000)).toBeUndefined();
  });

  it("rejects malformed input", () => {
    for (const bad of [undefined, 42, "", "nodot", "a.b.c", ".sig", "x".repeat(5000)]) {
      expect(verifyToken(bad, secret, "session", 0)).toBeUndefined();
    }
    const notJson = `${Buffer.from("not json").toString("base64url")}`;
    const signed = signToken({ purpose: "p", exp: 1 }, secret).split(".")[1];
    expect(verifyToken(`${notJson}.${signed}`, secret, "p", 0)).toBeUndefined();
  });

  it("rejects a correctly signed payload that isn't an object or lacks an expiry", async () => {
    const { createHmac } = await import("node:crypto");
    const sign = (json: string): string => {
      const body = Buffer.from(json).toString("base64url");
      return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
    };
    expect(verifyToken(sign("null"), secret, "p", 0)).toBeUndefined();
    expect(verifyToken(sign('{"purpose":"p"}'), secret, "p", 0)).toBeUndefined();
    expect(verifyToken(sign("not json"), secret, "p", 0)).toBeUndefined();
  });

  it("makes random ids and compares strings safely", () => {
    expect(randomId()).not.toBe(randomId());
    expect(randomId(32).length).toBeGreaterThanOrEqual(42);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("CRITICAL: allows up to the limit per window, then refuses with a retry-after", () => {
    const rl = new RateLimiter({ limit: 2, windowMs: 10_000 });
    expect(rl.hit("ip", 0)).toEqual({ allowed: true, remaining: 1, retryAfterSec: 0 });
    expect(rl.hit("ip", 1).allowed).toBe(true);
    expect(rl.hit("ip", 2_500)).toEqual({ allowed: false, remaining: 0, retryAfterSec: 8 });
    expect(rl.hit("other", 2_500).allowed).toBe(true);
    expect(rl.hit("ip", 10_000).allowed).toBe(true); // new window
  });

  it("bounds memory: expired windows are dropped first, then the oldest live ones", () => {
    const rl = new RateLimiter({ limit: 1, windowMs: 100, maxKeys: 2 });
    rl.hit("a", 0);
    rl.hit("b", 0);
    rl.hit("c", 200); // a and b expired → both pruned
    expect(rl.size).toBe(1);
    rl.hit("d", 210);
    rl.hit("e", 220); // full of live windows → oldest (c) evicted
    expect(rl.size).toBe(2);
    expect(rl.hit("c", 230).allowed).toBe(true);
  });
});

describe("cookies", () => {
  it("parses a Cookie header, keeping the first of duplicate names", () => {
    expect(parseCookies('a=1; b="two"; a=3; c=%E2%9C%93; bad; =x; d=%zz')).toEqual({ a: "1", b: "two", c: "✓", d: "%zz" });
    expect(parseCookies(undefined)).toEqual({});
  });

  it("CRITICAL: serializes HttpOnly, SameSite and Secure cookies", () => {
    expect(serializeCookie("s", "v 1", { maxAgeSec: 60.9, secure: true })).toBe("s=v%201; Path=/; Max-Age=60; HttpOnly; SameSite=Lax; Secure");
    expect(serializeCookie("s", "v", { maxAgeSec: -5, path: "/auth", secure: false, sameSite: "Strict" })).toBe("s=v; Path=/auth; Max-Age=0; HttpOnly; SameSite=Strict");
    expect(clearCookie("s", { secure: false })).toBe("s=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
  });
});

describe("ActivityLog", () => {
  it("records to the sink, keeps a bounded buffer and survives a throwing sink", () => {
    const seen: string[] = [];
    const log = new ActivityLog({ capacity: 3, sink: (e) => { seen.push(e.kind); if (e.kind === "logout") throw new Error("sink down"); } });
    for (const kind of ["login", "view", "action", "logout"] as const) log.record({ at: `t${kind}`, kind, email: "a@b.co" });
    expect(seen).toEqual(["login", "view", "action", "logout"]);
    expect(log.size).toBe(3);
    expect(log.recent().map((e) => e.kind)).toEqual(["logout", "action", "view"]);
    expect(log.recent(1)).toHaveLength(1);
    expect(log.recent(10, { kind: "view" })).toHaveLength(1);
    expect(log.recent(10, { email: "x@y.co" })).toHaveLength(0);
  });

  it("CRITICAL: summarizes each person: sign-ins, methods, screens, actions, last screen", () => {
    const log = new ActivityLog();
    log.record({ at: "2026-01-01T00:00:00Z", kind: "login", email: "a@b.co", method: "google" });
    log.record({ at: "2026-01-01T00:01:00Z", kind: "view", email: "a@b.co", screen: "console" });
    log.record({ at: "2026-01-01T00:02:00Z", kind: "view", email: "a@b.co", screen: "demo-lab" });
    log.record({ at: "2026-01-01T00:03:00Z", kind: "action", email: "a@b.co", path: "/api/trigger" });
    log.record({ at: "2026-01-01T00:04:00Z", kind: "login", email: "c@d.co", method: "email" });
    log.record({ at: "2026-01-01T00:05:00Z", kind: "login", email: "a@b.co", method: "email" });
    log.record({ at: "2026-01-01T00:05:30Z", kind: "login", email: "a@b.co", method: "email" });
    log.record({ at: "2026-01-01T00:06:00Z", kind: "link_denied", email: "z@z.co" });
    log.record({ at: "2026-01-01T00:07:00Z", kind: "logout", email: "c@d.co" });
    log.record({ at: "2026-01-01T00:07:00Z", kind: "logout", email: "e@f.co" });
    const users = log.users();
    expect(users.map((u) => u.email)).toEqual(["c@d.co", "e@f.co", "a@b.co"]);
    expect(users[2]).toMatchObject({ logins: 3, views: 2, actions: 1, lastScreen: "demo-lab", methods: ["google", "email"], firstSeen: "2026-01-01T00:00:00Z" });
  });

  it("accepts only label-shaped screen names", () => {
    expect(sanitizeLabel(" guided-demo ")).toBe("guided-demo");
    expect(sanitizeLabel("step 2/6")).toBe("step 2/6");
    expect(sanitizeLabel("<script>")).toBeUndefined();
    expect(sanitizeLabel("x".repeat(65))).toBeUndefined();
    expect(sanitizeLabel(3)).toBeUndefined();
  });
});

describe("Google OIDC", () => {
  const CLIENT = "client-123.apps.googleusercontent.com";
  const idToken = (claims: Record<string, unknown>): string =>
    `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
  const good = { iss: "https://accounts.google.com", aud: CLIENT, exp: 2_000, email: "Ana@Example.com", email_verified: true };

  it("builds the consent URL", () => {
    const url = new URL(googleAuthUrl({ clientId: CLIENT, redirectUri: "https://x/cb", state: "st", loginHint: "a@b.co" }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: CLIENT, redirect_uri: "https://x/cb", response_type: "code", scope: "openid email", state: "st", login_hint: "a@b.co" });
    expect(new URL(googleAuthUrl({ clientId: CLIENT, redirectUri: "r", state: "s" })).searchParams.has("login_hint")).toBe(false);
  });

  it("CRITICAL: accepts a verified email for our client and refuses anything else", () => {
    expect(emailFromIdToken(idToken(good), CLIENT, 1_000_000)).toEqual({ email: "ana@example.com" });
    expect(emailFromIdToken(idToken({ ...good, aud: [CLIENT, "other"], iss: "accounts.google.com", email_verified: "true" }), CLIENT, 0)).toEqual({ email: "ana@example.com" });
    expect(emailFromIdToken(idToken({ ...good, iss: "https://evil.example" }), CLIENT, 0)).toEqual({ error: "wrong_issuer" });
    expect(emailFromIdToken(idToken({ ...good, aud: "someone-else" }), CLIENT, 0)).toEqual({ error: "wrong_audience" });
    expect(emailFromIdToken(idToken(good), CLIENT, 2_000_000)).toEqual({ error: "expired_id_token" });
    expect(emailFromIdToken(idToken({ ...good, email_verified: false }), CLIENT, 0)).toEqual({ error: "email_not_verified" });
    expect(emailFromIdToken(idToken({ ...good, email: "" }), CLIENT, 0)).toEqual({ error: "no_email" });
  });

  it("rejects missing or malformed ID tokens", () => {
    expect(emailFromIdToken(undefined, CLIENT, 0)).toEqual({ error: "no_id_token" });
    expect(emailFromIdToken("a.b", CLIENT, 0)).toEqual({ error: "malformed_id_token" });
    expect(emailFromIdToken("a.!!!.c", CLIENT, 0)).toEqual({ error: "malformed_id_token" });
    expect(emailFromIdToken(`a.${Buffer.from("null").toString("base64url")}.c`, CLIENT, 0)).toEqual({ error: "malformed_id_token" });
  });

  it("exchanges the code at Google's token endpoint", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id_token: idToken(good) }) }));
    await expect(exchangeGoogleCode({ code: "c0de", clientId: CLIENT, clientSecret: "sh", redirectUri: "https://x/cb", fetchImpl, nowMs: 0 })).resolves.toEqual({ email: "ana@example.com" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe(GOOGLE_TOKEN_URL);
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({ code: "c0de", client_id: CLIENT, client_secret: "sh", redirect_uri: "https://x/cb", grant_type: "authorization_code" });
  });

  it("reports token-endpoint failures", async () => {
    const base = { code: "c", clientId: CLIENT, clientSecret: "s", redirectUri: "r", nowMs: 0 };
    await expect(exchangeGoogleCode({ ...base, fetchImpl: async () => { throw new Error("down"); } })).resolves.toEqual({ error: "token_endpoint_unreachable" });
    await expect(exchangeGoogleCode({ ...base, fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({}) }) })).resolves.toEqual({ error: "token_exchange_failed_400" });
    await expect(exchangeGoogleCode({ ...base, fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }) })).resolves.toEqual({ error: "no_id_token" });
  });
});

describe("email sender", () => {
  it("posts the message to Resend with the API key", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    await resendSender({ apiKey: "re_test", from: "Me <me@x.co>", fetchImpl }).send({ to: "a@b.co", subject: "S", html: "<p>h</p>", text: "t" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe(RESEND_URL);
    expect(init.headers.authorization).toBe("Bearer re_test");
    expect(JSON.parse(init.body)).toEqual({ from: "Me <me@x.co>", to: ["a@b.co"], subject: "S", html: "<p>h</p>", text: "t" });
  });

  it("throws when the provider refuses", async () => {
    const sender = resendSender({ apiKey: "k", from: "f", fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }) });
    await expect(sender.send({ to: "a@b.co", subject: "", html: "", text: "" })).rejects.toThrow("403");
  });

  it("builds the sign-in email with the link escaped in HTML", () => {
    const m = signInEmail('https://x/verify?token=a&b="c"', 15);
    expect(m.text).toContain('https://x/verify?token=a&b="c"');
    expect(m.html).toContain("https://x/verify?token=a&amp;b=&quot;c&quot;");
    expect(m.html).toContain("15 minutes");
  });
});

describe("authConfigFromEnv", () => {
  const secret = () => "generated";

  it("leaves sign-in off locally when nothing asks for it", () => {
    expect(authConfigFromEnv({}, secret)).toBeUndefined();
    expect(describeAuth(undefined)).toMatch(/open/);
  });

  it("CRITICAL: requires sign-in on Render even with no allowlist (fails closed)", () => {
    const c = authConfigFromEnv({ RENDER: "true" }, secret)!;
    expect(c).toBeDefined();
    expect(isAllowlistEmpty(c.allowlist)).toBe(true);
    expect(c.secret).toBe("generated");
    expect(describeAuth(c)).toMatch(/nobody can sign in/);
    expect(describeAuth(c)).toMatch(/NO sign-in method/);
    expect(authConfigFromEnv({ AOP_AUTH_REQUIRED: "true" }, secret)).toBeDefined();
    expect(authConfigFromEnv({ AOP_ALLOWED_EMAILS: "junk" }, secret)).toBeDefined();
  });

  it("reads every setting", () => {
    const c = authConfigFromEnv({
      AOP_ALLOWED_EMAILS: "a@b.co, @corp.io", AOP_AUTH_SECRET: " sekrit ", AOP_SESSION_HOURS: "2",
      RENDER_EXTERNAL_URL: "https://ct.onrender.com/", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "gs",
      RESEND_API_KEY: "re", AOP_EMAIL_FROM: "X <x@y.co>", AOP_ACTIVITY_SLACK_CHANNEL: "C1",
    }, secret)!;
    expect(c).toMatchObject({
      secret: "sekrit", secretIsEphemeral: false, sessionTtlMs: 7_200_000, publicUrl: "https://ct.onrender.com", secureCookies: true,
      google: { clientId: "id", clientSecret: "gs" }, email: { apiKey: "re", from: "X <x@y.co>" }, activitySlackChannel: "C1",
    });
    expect([...c.admins.emails]).toEqual(["a@b.co"]);
    expect(c.admins.domains.size).toBe(0);
    expect(describeAuth(c)).toBe("Access: sign-in required via Google + email link; allowlist 1 address(es), 1 domain(s).");
  });

  it("uses explicit admins (addresses only), defaults and guards bad values", () => {
    const c = authConfigFromEnv({ AOP_ALLOWED_EMAILS: "a@b.co", AOP_ADMIN_EMAILS: "boss@b.co @b.co", AOP_SESSION_HOURS: "nope", AOP_PUBLIC_URL: "http://localhost:4000", RESEND_API_KEY: "re", GOOGLE_CLIENT_ID: "only-id" }, secret)!;
    expect([...c.admins.emails]).toEqual(["boss@b.co"]);
    expect(c.admins.domains.size).toBe(0);
    expect(c.sessionTtlMs).toBe(12 * 3_600_000);
    expect(c.secureCookies).toBe(false);
    expect(c.google).toBeUndefined();
    expect(c.email?.from).toContain("onboarding@resend.dev");
    expect(describeAuth(c)).toMatch(/via email link;.*sessions end on restart/);
    expect(authConfigFromEnv({ AOP_ALLOWED_EMAILS: "a@b.co", AOP_SESSION_HOURS: "99999" }, secret)!.sessionTtlMs).toBe(30 * 24 * 3_600_000);
    expect(authConfigFromEnv({ AOP_ALLOWED_EMAILS: "a@b.co" })!.secret).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("pages", () => {
  it("CRITICAL: escapes everything user-supplied", () => {
    const evil = `<img src=x onerror="alert(1)">`;
    for (const page of [
      loginPage({ google: true, email: true, error: evil, notice: evil, emailValue: evil }),
      checkEmailPage(evil, 15),
      confirmLinkPage(evil, evil),
      activityPage({ viewer: evil, since: "2026-01-01T00:00:00.000Z", users: [{ email: evil, logins: 1, views: 0, actions: 0, firstSeen: "t", lastSeen: "t", methods: ["google"], lastScreen: evil }], events: [{ at: "t", kind: "view", email: evil, screen: evil, detail: evil }] }),
    ]) {
      expect(page).not.toContain("<img");
      expect(page).toContain("&lt;img");
    }
  });

  it("shows only the configured sign-in methods", () => {
    expect(loginPage({ google: true, email: false })).toContain("Continue with Google");
    expect(loginPage({ google: true, email: false })).not.toContain("/auth/email");
    expect(loginPage({ google: false, email: true })).toContain('action="/auth/email"');
    expect(loginPage({ google: false, email: false })).toContain("isn't configured");
  });

  it("renders the wait time and activity rows for every event kind", () => {
    expect(tooManyPage(30)).toContain("30 seconds");
    expect(tooManyPage(600)).toContain("10 minutes");
    const page = activityPage({ viewer: "a@b.co", since: "2026-01-01T00:00:00.000Z", users: [], events: [
      { at: "2026-01-01T00:00:01.000Z", kind: "action", email: "a@b.co", path: "/api/trigger", detail: "profile-p1", status: 200 },
      { at: "2026-01-01T00:00:02.000Z", kind: "login_denied", method: "google", detail: "not_on_allowlist" },
      { at: "2026-01-01T00:00:03.000Z", kind: "view", email: "a@b.co", screen: "console" },
      { at: "2026-01-01T00:00:04.000Z", kind: "mystery" as never },
    ] });
    expect(page).toContain("/api/trigger · profile-p1 → 200");
    expect(page).toContain("google · not_on_allowlist");
    expect(page).toContain("2026-01-01 00:00:01Z");
    expect(page).toContain("No sign-ins yet.");
    expect(activityPage({ viewer: "a", since: "s", users: [], events: [] })).toContain("Nothing yet.");
  });
});
