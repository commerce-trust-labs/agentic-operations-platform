import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { registerAuth, signedInEmail, LIMITS, SESSION_COOKIE, STATE_COOKIE, pathOf, type AuthHandle } from "./register-auth.js";
import { parseAllowlist } from "./allowlist.js";
import type { AuthConfig } from "./config.js";
import type { EmailMessage } from "./email-sender.js";
import type { ActivityEvent } from "./activity-log.js";
import { signToken } from "./signed-token.js";
import { buildServer } from "../server.js";

const CLIENT = "cid.apps.googleusercontent.com";
const SECRET = "test-secret-0123456789";
const T0 = Date.parse("2026-12-04T10:00:00Z");

function config(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    secret: SECRET, secretIsEphemeral: false,
    allowlist: parseAllowlist("owner@gmail.com @homedepot.com"),
    admins: { emails: new Set(["owner@gmail.com"]), domains: new Set() },
    sessionTtlMs: 3_600_000, publicUrl: "https://ct.example.com", secureCookies: true,
    google: { clientId: CLIENT, clientSecret: "gsecret" },
    email: { apiKey: "re_test", from: "X <x@y.co>" },
    ...overrides,
  };
}

const idToken = (email: string, extra: Record<string, unknown> = {}): string =>
  `h.${Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: CLIENT, exp: T0 / 1000 + 3600, email, email_verified: true, ...extra })).toString("base64url")}.s`;

interface Harness {
  app: FastifyInstance;
  auth: AuthHandle;
  sent: EmailMessage[];
  logged: ActivityEvent[];
  notified: ActivityEvent[];
  clock: { now: number };
  googleEmail: { value: string | undefined };
}

async function harness(cfg: AuthConfig = config(), opts: { failSend?: boolean } = {}): Promise<Harness> {
  const app = Fastify();
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body: string, done) => done(null, Object.fromEntries(new URLSearchParams(body))));
  const sent: EmailMessage[] = [];
  const logged: ActivityEvent[] = [];
  const notified: ActivityEvent[] = [];
  const clock = { now: T0 };
  const googleEmail: { value: string | undefined } = { value: "owner@gmail.com" };
  const auth = registerAuth(app, cfg, {
    now: () => clock.now,
    fetchImpl: async () => googleEmail.value === undefined
      ? { ok: false, status: 400, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => ({ id_token: idToken(googleEmail.value!) }) },
    emailSender: { send: async (m) => { if (opts.failSend) throw new Error("down"); sent.push(m); } },
    sink: (e) => logged.push(e),
    notify: (e) => notified.push(e),
  });
  app.get("/", async () => "console");
  app.get("/api/data", async (req) => ({ who: signedInEmail(req) }));
  app.post("/api/trigger", async () => ({ ok: true }));
  app.post("/api/playback", async () => ({ ok: true }));
  app.get("/healthz", async () => ({ ok: true }));
  app.post("/slack/events", async () => ({ ok: true }));
  await app.ready();
  return { app, auth, sent, logged, notified, clock, googleEmail };
}

const cookieOf = (res: { headers: Record<string, unknown> }, name: string): string | undefined => {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  const hit = list.find((c) => c.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1, hit.indexOf(";")) : undefined;
};

function sessionCookie(email: string, exp = T0 + 3_600_000): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(signToken({ purpose: "session", email, exp }, SECRET))}`;
}

async function googleLogin(h: Harness): Promise<LightMyRequestResponse> {
  const start = await h.app.inject({ url: "/auth/google" });
  const state = new URL(String(start.headers.location)).searchParams.get("state")!;
  const stateCookie = cookieOf(start, STATE_COOKIE)!;
  return h.app.inject({ url: `/auth/google/callback?code=abc&state=${state}`, headers: { cookie: `${STATE_COOKIE}=${stateCookie}` } });
}

async function emailLink(h: Harness, email: string, ip = "1.1.1.1"): Promise<string | undefined> {
  const before = h.sent.length;
  await h.app.inject({ method: "POST", url: "/auth/email", payload: `email=${encodeURIComponent(email)}`, headers: { "content-type": "application/x-www-form-urlencoded" }, remoteAddress: ip });
  const msg = h.sent[before];
  return msg ? /token=([^\s"&]+)/.exec(msg.text)?.[1] : undefined;
}

describe("the sign-in gate", () => {
  let h: Harness;
  beforeEach(async () => { h = await harness(); });
  afterEach(async () => { await h.app.close(); });

  it("CRITICAL: sends signed-out browsers to /login and gives API callers 401", async () => {
    const page = await h.app.inject({ url: "/", headers: { accept: "text/html" } });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe("/login");
    const api = await h.app.inject({ url: "/api/data" });
    expect(api.statusCode).toBe(401);
    expect(api.json()).toEqual({ error: "authentication required", login: "/login" });
  });

  it("CRITICAL: keeps /healthz and the Slack callbacks open (Slack signs its own requests)", async () => {
    expect((await h.app.inject({ url: "/healthz" })).statusCode).toBe(200);
    expect((await h.app.inject({ method: "POST", url: "/slack/events", payload: {} })).statusCode).toBe(200);
  });

  it("CRITICAL: admits a valid session and exposes the email to handlers", async () => {
    const res = await h.app.inject({ url: "/api/data", headers: { cookie: sessionCookie("owner@gmail.com") } });
    expect(res.json()).toEqual({ who: "owner@gmail.com" });
    const me = await h.app.inject({ url: "/auth/me", headers: { cookie: sessionCookie("owner@gmail.com") } });
    expect(me.json()).toEqual({ email: "owner@gmail.com", admin: true });
  });

  it("CRITICAL: refuses expired or forged sessions, and anyone since removed from the allowlist", async () => {
    expect((await h.app.inject({ url: "/api/data", headers: { cookie: sessionCookie("owner@gmail.com", T0) } })).statusCode).toBe(401);
    const forged = `${SESSION_COOKIE}=${signToken({ purpose: "session", email: "owner@gmail.com", exp: T0 + 1e6 }, "wrong-secret")}`;
    expect((await h.app.inject({ url: "/api/data", headers: { cookie: forged } })).statusCode).toBe(401);
    expect((await h.app.inject({ url: "/api/data", headers: { cookie: sessionCookie("gone@gmail.com") } })).statusCode).toBe(401);
    expect((await h.app.inject({ url: "/auth/me" })).statusCode).toBe(401);
  });

  it("shows the login page, or skips it when already signed in", async () => {
    const page = await h.app.inject({ url: "/login?e=link_invalid" });
    expect(page.body).toContain("Continue with Google");
    expect(page.body).toContain("invalid, expired or already used");
    expect((await h.app.inject({ url: "/login?out=1" })).body).toContain("signed out");
    const signedIn = await h.app.inject({ url: "/login", headers: { cookie: sessionCookie("owner@gmail.com") } });
    expect(signedIn.headers.location).toBe("/");
  });

  it("signs out: clears the cookie and records it", async () => {
    const res = await h.app.inject({ url: "/auth/logout", headers: { cookie: sessionCookie("owner@gmail.com") } });
    expect(res.headers.location).toBe("/login?out=1");
    expect(cookieOf(res, SESSION_COOKIE)).toBe("");
    expect(h.logged.at(-1)).toMatchObject({ kind: "logout", email: "owner@gmail.com" });
    expect((await h.app.inject({ method: "POST", url: "/auth/logout" })).statusCode).toBe(302);
  });

  it("strips the query string when matching paths", () => {
    expect(pathOf("/a/b?x=1")).toBe("/a/b");
    expect(pathOf("/a")).toBe("/a");
  });
});

describe("Sign in with Google", () => {
  let h: Harness;
  beforeEach(async () => { h = await harness(); });
  afterEach(async () => { await h.app.close(); });

  it("redirects to Google with our callback and a state cookie", async () => {
    const res = await h.app.inject({ url: "/auth/google" });
    const url = new URL(String(res.headers.location));
    expect(url.hostname).toBe("accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe("https://ct.example.com/auth/google/callback");
    expect(cookieOf(res, STATE_COOKIE)).toBeTruthy();
  });

  it("CRITICAL: signs in an allowlisted Google account, sets a Secure HttpOnly session, records and notifies", async () => {
    const res = await googleLogin(h);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/");
    const raw = (res.headers["set-cookie"] as string[]).find((c) => c.startsWith(SESSION_COOKIE))!;
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/Secure/);
    const me = await h.app.inject({ url: "/auth/me", headers: { cookie: `${SESSION_COOKIE}=${cookieOf(res, SESSION_COOKIE)}` } });
    expect(me.json()).toEqual({ email: "owner@gmail.com", admin: true });
    expect(h.logged.find((e) => e.kind === "login")).toMatchObject({ email: "owner@gmail.com", method: "google" });
    expect(h.notified.map((e) => e.kind)).toEqual(["login"]);
  });

  it("CRITICAL: refuses a Google account that isn't on the allowlist", async () => {
    h.googleEmail.value = "stranger@gmail.com";
    const res = await googleLogin(h);
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("stranger@gmail.com isn&#39;t on the access list");
    expect(cookieOf(res, SESSION_COOKIE)).toBeUndefined();
    expect(h.notified.at(-1)).toMatchObject({ kind: "login_denied", email: "stranger@gmail.com" });
  });

  it("CRITICAL: refuses a callback with a missing or mismatched state (login CSRF)", async () => {
    const noCookie = await h.app.inject({ url: "/auth/google/callback?code=abc&state=xyz" });
    expect(noCookie.headers.location).toBe("/login?e=google_state");
    const start = await h.app.inject({ url: "/auth/google" });
    const wrong = await h.app.inject({ url: "/auth/google/callback?code=abc&state=other", headers: { cookie: `${STATE_COOKIE}=${cookieOf(start, STATE_COOKIE)}` } });
    expect(wrong.headers.location).toBe("/login?e=google_state");
  });

  it("handles cancel, a missing code and a failed exchange", async () => {
    expect((await h.app.inject({ url: "/auth/google/callback?error=access_denied" })).headers.location).toBe("/login?e=google_cancelled");
    const start = await h.app.inject({ url: "/auth/google" });
    const state = new URL(String(start.headers.location)).searchParams.get("state");
    const cookie = { cookie: `${STATE_COOKIE}=${cookieOf(start, STATE_COOKIE)}` };
    expect((await h.app.inject({ url: `/auth/google/callback?state=${state}`, headers: cookie })).headers.location).toBe("/login?e=google_failed");
    h.googleEmail.value = undefined;
    expect((await h.app.inject({ url: `/auth/google/callback?code=x&state=${state}`, headers: cookie })).headers.location).toBe("/login?e=google_failed");
    expect(h.logged.at(-1)).toMatchObject({ kind: "login_denied", detail: "token_exchange_failed_400" });
  });

  it("says so when Google isn't configured", async () => {
    const off = await harness(config({ google: undefined }));
    expect((await off.app.inject({ url: "/auth/google" })).headers.location).toBe("/login?e=google_off");
    expect((await off.app.inject({ url: "/auth/google/callback?code=x" })).headers.location).toBe("/login?e=google_off");
    expect((await off.app.inject({ url: "/login" })).body).not.toContain("Continue with Google");
    await off.app.close();
  });
});

describe("emailed sign-in link", () => {
  let h: Harness;
  beforeEach(async () => { h = await harness(); });
  afterEach(async () => { await h.app.close(); });

  it("CRITICAL: emails a link to an allowlisted address; the link page confirms, the POST signs in once", async () => {
    const token = await emailLink(h, "Pat@HomeDepot.com");
    expect(h.sent[0]?.to).toBe("pat@homedepot.com");
    expect(h.sent[0]?.text).toContain("https://ct.example.com/auth/email/verify?token=");
    const landing = await h.app.inject({ url: `/auth/email/verify?token=${token}` });
    expect(landing.statusCode).toBe(200);
    expect(landing.body).toContain("pat@homedepot.com");
    expect(cookieOf(landing, SESSION_COOKIE)).toBeUndefined(); // a mail scanner opening the link doesn't sign in

    const post = (t: string | undefined) => h.app.inject({ method: "POST", url: "/auth/email/verify", payload: `token=${t}`, headers: { "content-type": "application/x-www-form-urlencoded" } });
    const first = await post(token);
    expect(first.headers.location).toBe("/");
    expect(cookieOf(first, SESSION_COOKIE)).toBeTruthy();
    expect(h.logged.find((e) => e.kind === "login")).toMatchObject({ email: "pat@homedepot.com", method: "email" });

    const replay = await post(token);
    expect(replay.headers.location).toBe("/login?e=link_invalid");
    expect((await h.app.inject({ url: `/auth/email/verify?token=${token}` })).headers.location).toBe("/login?e=link_invalid");
  });

  it("CRITICAL: never emails an address off the allowlist, but answers the same way", async () => {
    const res = await h.app.inject({ method: "POST", url: "/auth/email", payload: "email=eve@evil.com", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Check your email");
    expect(h.sent).toHaveLength(0);
    expect(h.logged.at(-1)).toMatchObject({ kind: "link_denied", email: "eve@evil.com" });
  });

  it("CRITICAL: rejects an expired link", async () => {
    const token = await emailLink(h, "owner@gmail.com");
    h.clock.now += 16 * 60_000;
    const res = await h.app.inject({ method: "POST", url: "/auth/email/verify", payload: `token=${token}`, headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(res.headers.location).toBe("/login?e=link_invalid");
  });

  it("refuses a still-valid link whose address was removed from the allowlist", async () => {
    const strict = await harness(config({ allowlist: parseAllowlist("owner@gmail.com") }));
    const token = encodeURIComponent(signToken({ purpose: "email_link", email: "pat@homedepot.com", jti: "j1", exp: T0 + 60_000 }, SECRET));
    const res = await strict.app.inject({ method: "POST", url: "/auth/email/verify", payload: `token=${token}`, headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(res.statusCode).toBe(403);
    await strict.app.close();
  });

  it("validates the address and copes with a failed send", async () => {
    const bad = await h.app.inject({ method: "POST", url: "/auth/email", payload: "email=nope", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain("valid email");
    const empty = await h.app.inject({ method: "POST", url: "/auth/email", payload: "", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(empty.statusCode).toBe(400);
    const failing = await harness(config(), { failSend: true });
    const res = await failing.app.inject({ method: "POST", url: "/auth/email", payload: "email=owner@gmail.com", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(res.body).toContain("Check your email");
    expect(failing.logged.at(-1)).toMatchObject({ kind: "link_requested", detail: "send_failed" });
    await failing.app.close();
  });

  it("says so when email links aren't configured", async () => {
    const off = await harness(config({ email: undefined }));
    // The harness always injects a sender, so build one without it.
    await off.app.close();
    const app = Fastify();
    app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_r, b: string, d) => d(null, Object.fromEntries(new URLSearchParams(b))));
    registerAuth(app, config({ email: undefined }), { sink: () => undefined });
    const res = await app.inject({ method: "POST", url: "/auth/email", payload: "email=owner@gmail.com", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(res.statusCode).toBe(404);
    expect((await app.inject({ url: "/login" })).body).not.toContain('action="/auth/email"');
    await app.close();
  });
});

describe("rate limiting", () => {
  let h: Harness;
  beforeEach(async () => { h = await harness(); });
  afterEach(async () => { await h.app.close(); });

  it("CRITICAL: caps links per address, then per IP, and records the refusal", async () => {
    for (let i = 0; i < LIMITS.linkPerEmail.limit; i++) expect(await emailLink(h, "owner@gmail.com")).toBeTruthy();
    const res = await h.app.inject({ method: "POST", url: "/auth/email", payload: "email=owner@gmail.com", headers: { "content-type": "application/x-www-form-urlencoded" }, remoteAddress: "1.1.1.1" });
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.body).toContain("Too many attempts");
    expect(h.logged.at(-1)).toMatchObject({ kind: "rate_limited", detail: "linkPerEmail" });

    for (let i = LIMITS.linkPerEmail.limit + 1; i < LIMITS.linkPerIp.limit; i++) await emailLink(h, `p${i}@homedepot.com`);
    const ipCapped = await h.app.inject({ method: "POST", url: "/auth/email", payload: "email=new@homedepot.com", headers: { "content-type": "application/x-www-form-urlencoded" }, remoteAddress: "1.1.1.1" });
    expect(ipCapped.statusCode).toBe(429);
    expect((await emailLink(h, "new@homedepot.com", "2.2.2.2"))).toBeTruthy(); // another IP is unaffected
  });

  it("CRITICAL: caps total links sent, whatever the IP", async () => {
    let sent = 0;
    for (let i = 0; sent < LIMITS.linkGlobal.limit; i++) if (await emailLink(h, `u${i}@homedepot.com`, `10.0.${Math.floor(i / 5)}.${i % 5}`)) sent++;
    const res = await h.app.inject({ method: "POST", url: "/auth/email", payload: "email=last@homedepot.com", headers: { "content-type": "application/x-www-form-urlencoded" }, remoteAddress: "9.9.9.9" });
    expect(res.statusCode).toBe(429);
    expect(h.logged.at(-1)).toMatchObject({ detail: "linkGlobal" });
  });

  it("caps Google sign-in attempts per IP", async () => {
    for (let i = 0; i < LIMITS.authPerIp.limit; i++) await h.app.inject({ url: "/auth/google", remoteAddress: "3.3.3.3" });
    const res = await h.app.inject({ url: "/auth/google", remoteAddress: "3.3.3.3" });
    expect(res.statusCode).toBe(429);
    h.clock.now += LIMITS.authPerIp.windowMs;
    expect((await h.app.inject({ url: "/auth/google", remoteAddress: "3.3.3.3" })).statusCode).toBe(302);
  });

  it("CRITICAL: caps heavy actions and all API calls per signed-in user, with JSON 429s", async () => {
    const cookie = { cookie: sessionCookie("owner@gmail.com") };
    for (let i = 0; i < LIMITS.heavyPerUser.limit; i++) expect((await h.app.inject({ method: "POST", url: "/api/trigger", payload: {}, headers: cookie })).statusCode).toBe(200);
    const heavy = await h.app.inject({ method: "POST", url: "/api/trigger", payload: {}, headers: cookie });
    expect(heavy.statusCode).toBe(429);
    expect(heavy.json()).toMatchObject({ error: "rate_limited" });
    expect((await h.app.inject({ url: "/api/data", headers: cookie })).statusCode).toBe(200); // reads still fine
    expect((await h.app.inject({ url: "/api/data", headers: { cookie: sessionCookie("pat@homedepot.com") } })).statusCode).toBe(200); // other users unaffected

    for (let i = LIMITS.heavyPerUser.limit + 2; i < LIMITS.apiPerUser.limit; i++) await h.app.inject({ url: "/api/data", headers: cookie });
    expect((await h.app.inject({ url: "/api/data", headers: cookie })).statusCode).toBe(429);
  });
});

describe("activity tracking", () => {
  let h: Harness;
  beforeEach(async () => { h = await harness(); });
  afterEach(async () => { await h.app.close(); });
  const owner = { cookie: sessionCookie("owner@gmail.com") };
  const pat = { cookie: sessionCookie("pat@homedepot.com") };

  it("CRITICAL: records screens viewed and actions taken, with who did them", async () => {
    expect((await h.app.inject({ method: "POST", url: "/api/activity/view", payload: { screen: "demo-lab" }, headers: pat })).statusCode).toBe(204);
    await h.app.inject({ method: "POST", url: "/api/activity/view", payload: { screen: "guided-demo", detail: "step 2/6" }, headers: pat });
    await h.app.inject({ method: "POST", url: "/api/trigger", payload: { key: "profile-p1" }, headers: pat });
    await h.app.inject({ method: "POST", url: "/api/playback", payload: { delayMs: 5 }, headers: pat }); // too noisy to audit
    expect(h.logged.map((e) => [e.kind, e.email, e.screen ?? e.path, e.detail])).toEqual([
      ["view", "pat@homedepot.com", "demo-lab", undefined],
      ["view", "pat@homedepot.com", "guided-demo", "step 2/6"],
      ["action", "pat@homedepot.com", "/api/trigger", "profile-p1"],
    ]);
    expect(h.logged[2]?.status).toBe(200);
  });

  it("rejects junk screen names and quietly drops view floods", async () => {
    expect((await h.app.inject({ method: "POST", url: "/api/activity/view", payload: { screen: "<x>" }, headers: pat })).statusCode).toBe(400);
    for (let i = 0; i < LIMITS.viewsPerUser.limit + 5; i++) await h.app.inject({ method: "POST", url: "/api/activity/view", payload: { screen: "console" }, headers: pat });
    expect(h.logged.filter((e) => e.kind === "view")).toHaveLength(LIMITS.viewsPerUser.limit);
  });

  it("CRITICAL: shows the activity page and JSON to admins only", async () => {
    await h.app.inject({ method: "POST", url: "/api/activity/view", payload: { screen: "demo-lab" }, headers: pat });
    expect((await h.app.inject({ url: "/admin/activity", headers: pat })).statusCode).toBe(403);
    expect((await h.app.inject({ url: "/api/admin/activity", headers: pat })).statusCode).toBe(403);
    expect((await h.app.inject({ url: "/admin/activity", headers: { accept: "text/html" } })).headers.location).toBe("/login");

    const page = await h.app.inject({ url: "/admin/activity", headers: owner });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("pat@homedepot.com");
    expect(page.body).toContain("demo-lab");
    const json = (await h.app.inject({ url: "/api/admin/activity?email=pat@homedepot.com&limit=10", headers: owner })).json();
    expect(json.since).toBe(h.auth.since);
    expect(json.users[0]).toMatchObject({ email: "pat@homedepot.com", views: 1 });
    expect(json.events.every((e: ActivityEvent) => e.email === "pat@homedepot.com")).toBe(true);
    expect(h.auth.activity.size).toBeGreaterThan(0);
  });

  it("logs to the Fastify logger by default", async () => {
    const lines: string[] = [];
    const app = Fastify({ logger: { level: "info", stream: { write: (l: string) => { lines.push(l); } } } });
    registerAuth(app, config());
    await app.inject({ url: "/auth/logout", headers: { cookie: sessionCookie("owner@gmail.com", Date.now() + 60_000) } });
    expect(lines.some((l) => l.includes('"activity"') && l.includes("owner@gmail.com"))).toBe(true);
    await app.close();
  });
});

describe("buildServer wiring", () => {
  it("CRITICAL: gates the real server when auth is configured, and leaves it open when not", async () => {
    const gated = buildServer({ auth: config(), authDeps: { sink: () => undefined } });
    expect((await gated.inject({ url: "/healthz" })).statusCode).toBe(200);
    expect((await gated.inject({ url: "/api/opc" })).statusCode).toBe(401);
    expect((await gated.inject({ url: "/", headers: { accept: "text/html" } })).headers.location).toBe("/login");
    expect((await gated.inject({ url: "/api/opc", headers: { cookie: sessionCookie("owner@gmail.com", Date.now() + 60_000) } })).statusCode).toBe(200);
    const login = await gated.inject({ method: "POST", url: "/auth/email", payload: "email=bad", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(login.statusCode).toBe(400);
    await gated.close();

    const open = buildServer({});
    expect((await open.inject({ url: "/api/opc" })).statusCode).toBe(200);
    expect((await open.inject({ url: "/login" })).statusCode).toBe(404);
    await open.close();
  });
});
