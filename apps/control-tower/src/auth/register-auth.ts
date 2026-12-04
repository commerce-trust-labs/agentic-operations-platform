/**
 * Sign-in, rate limiting and activity tracking for the Control Tower.
 *
 * Replaces the old shared password. People sign in with Google or with a
 * one-time link emailed to them; either way the address must be on the
 * allowlist (config.ts). A signed, HttpOnly session cookie keeps them signed
 * in. Removing someone from the allowlist locks them out on their next request.
 *
 * Open (no sign-in): /healthz, the two Slack callbacks (Slack's request
 * signature protects those), /login and /auth/*. Everything else needs a
 * session: browsers are sent to /login, API calls get 401.
 *
 * Rate limits (in memory, per instance; see LIMITS):
 *   - sign-in endpoints per IP; emailed links per IP, per address and overall
 *   - API calls per signed-in user, with a tighter cap on the heavy actions
 *     (trigger an incident, reset, onboard an app)
 *
 * Activity: sign-ins (and refusals), links sent, sign-outs, screens viewed in
 * the UI (POST /api/activity/view) and every state-changing API call, with the
 * signed-in email. Admins see it at /admin/activity; it's also logged.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isAllowed, normalizeEmail } from "./allowlist.js";
import { ActivityLog, sanitizeLabel, type ActivityEvent, type LoginMethod } from "./activity-log.js";
import type { AuthConfig } from "./config.js";
import { clearCookie, parseCookies, serializeCookie } from "./cookies.js";
import { resendSender, signInEmail, type EmailSender } from "./email-sender.js";
import { exchangeGoogleCode, googleAuthUrl, type FetchLike } from "./google-oidc.js";
import { activityPage, checkEmailPage, confirmLinkPage, loginPage, tooManyPage } from "./pages.js";
import { RateLimiter, type RateLimitRule } from "./rate-limit.js";
import { randomId, safeEqual, signToken, verifyToken } from "./signed-token.js";

export const SESSION_COOKIE = "aop_session";
export const STATE_COOKIE = "aop_oauth_state";
export const LINK_TTL_MINUTES = 15;
const STATE_TTL_MS = 10 * 60_000;

export const LIMITS = {
  /** Google redirect/callback and link confirmation, per IP. */
  authPerIp: { limit: 30, windowMs: 5 * 60_000 },
  /** "Email me a link" requests, per IP. */
  linkPerIp: { limit: 10, windowMs: 15 * 60_000 },
  /** Links sent to one address. */
  linkPerEmail: { limit: 3, windowMs: 15 * 60_000 },
  /** Links sent in total (protects the email provider's quota). */
  linkGlobal: { limit: 60, windowMs: 60 * 60_000 },
  /** Any /api call, per signed-in user. */
  apiPerUser: { limit: 600, windowMs: 60_000 },
  /** Trigger / reset / onboard, per signed-in user. */
  heavyPerUser: { limit: 30, windowMs: 5 * 60_000 },
  /** Screen-view beacons, per signed-in user (excess is dropped, not an error). */
  viewsPerUser: { limit: 120, windowMs: 60_000 },
} satisfies Record<string, RateLimitRule>;

const OPEN_PATHS = new Set([
  "/healthz", "/slack/events", "/slack/interactions",
  "/login", "/auth/google", "/auth/google/callback", "/auth/email", "/auth/email/verify", "/auth/logout", "/auth/me",
]);
const HEAVY_PATHS = new Set(["/api/trigger", "/api/reset", "/api/customer-domain/reset", "/api/onboarding/apps"]);
/** POSTs that aren't worth an audit line (view beacons are recorded as views; the speed slider fires on every drag). */
const UNAUDITED_POSTS = new Set(["/api/activity/view", "/api/playback"]);

const LOGIN_ERRORS: Record<string, string> = {
  google_off: "Google sign-in isn't set up on this server.",
  google_cancelled: "Google sign-in was cancelled.",
  google_state: "That Google sign-in attempt expired. Please try again.",
  google_failed: "Google sign-in failed. Please try again.",
  link_invalid: "That sign-in link is invalid, expired or already used. Request a new one.",
};

export interface AuthDeps {
  now?: () => number;
  fetchImpl?: FetchLike;
  /** Overrides the Resend sender built from config.email (tests). */
  emailSender?: EmailSender;
  /** Where every activity event goes besides the in-memory buffer (default: the Fastify logger). */
  sink?: (e: ActivityEvent) => void;
  /** Extra notification for sign-in events (e.g. a Slack post). */
  notify?: (e: ActivityEvent) => void;
}

export interface AuthHandle {
  activity: ActivityLog;
  since: string;
}

const signedIn = new WeakMap<FastifyRequest, string>();
/** The signed-in email for this request, if any. */
export function signedInEmail(req: FastifyRequest): string | undefined {
  return signedIn.get(req);
}

export function pathOf(url: string): string {
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

export function registerAuth(app: FastifyInstance, config: AuthConfig, deps: AuthDeps = {}): AuthHandle {
  const now = deps.now ?? Date.now;
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  const mailer: EmailSender | undefined = deps.emailSender ?? (config.email ? resendSender({ ...config.email, fetchImpl }) : undefined);
  const sink = deps.sink ?? ((e: ActivityEvent) => app.log.info({ activity: e }, `activity ${e.kind}`));
  const activity = new ActivityLog({
    sink: (e) => {
      sink(e);
      if (deps.notify && (e.kind === "login" || e.kind === "login_denied")) deps.notify(e);
    },
  });
  const since = new Date(now()).toISOString();
  const limiters = Object.fromEntries(Object.entries(LIMITS).map(([k, rule]) => [k, new RateLimiter(rule)])) as Record<keyof typeof LIMITS, RateLimiter>;
  const usedLinks = new Map<string, number>();

  const iso = (): string => new Date(now()).toISOString();
  const record = (req: FastifyRequest, e: Omit<ActivityEvent, "at" | "ip">): void => activity.record({ at: iso(), ip: req.ip, ...e });
  const secure = (req: FastifyRequest): boolean => config.secureCookies || req.protocol === "https";
  const baseUrl = (req: FastifyRequest): string => config.publicUrl ?? `${req.protocol}://${req.headers.host ?? "localhost"}`;
  const isAdmin = (email: string): boolean => isAllowed(email, config.admins);
  const html = (reply: FastifyReply, body: string, code = 200): FastifyReply =>
    reply.code(code).header("content-type", "text/html; charset=utf-8").header("cache-control", "no-store").send(body);
  const redirect = (reply: FastifyReply, to: string): FastifyReply => reply.code(302).header("location", to).header("cache-control", "no-store").send();
  const loginWith = (reply: FastifyReply, extra: { error?: string | undefined; notice?: string | undefined; emailValue?: string | undefined } = {}, code = 200): FastifyReply =>
    html(reply, loginPage({ google: Boolean(config.google), email: Boolean(mailer), ...extra }), code);

  /** Count a hit; on refusal, record it and send 429 (HTML for forms, JSON for the API). */
  const limited = (req: FastifyRequest, reply: FastifyReply, limiter: RateLimiter, key: string, rule: string, asHtml: boolean): boolean => {
    const r = limiter.hit(key, now());
    if (r.allowed) return false;
    record(req, { kind: "rate_limited", email: signedIn.get(req), detail: rule, path: pathOf(req.url) });
    reply.header("retry-after", String(r.retryAfterSec));
    if (asHtml) html(reply, tooManyPage(r.retryAfterSec), 429);
    else reply.code(429).send({ error: "rate_limited", retryAfterSec: r.retryAfterSec });
    return true;
  };

  const readSession = (req: FastifyRequest): string | undefined => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const payload = token ? verifyToken(token, config.secret, "session", now()) : undefined;
    const email = payload ? normalizeEmail(payload.email) : undefined;
    return email && isAllowed(email, config.allowlist) ? email : undefined;
  };

  const startSession = (req: FastifyRequest, reply: FastifyReply, email: string, method: LoginMethod): FastifyReply => {
    const token = signToken({ purpose: "session", email, method, sid: randomId(9), exp: now() + config.sessionTtlMs }, config.secret);
    reply.header("set-cookie", serializeCookie(SESSION_COOKIE, token, { maxAgeSec: config.sessionTtlMs / 1000, secure: secure(req) }));
    record(req, { kind: "login", email, method });
    return redirect(reply, "/");
  };

  // ── the gate ──
  app.addHook("onRequest", async (req, reply) => {
    const path = pathOf(req.url);
    const email = readSession(req);
    if (email) signedIn.set(req, email);
    if (OPEN_PATHS.has(path)) return;
    if (!email) {
      if (req.method === "GET" && String(req.headers.accept ?? "").includes("text/html")) return redirect(reply, "/login");
      return reply.code(401).send({ error: "authentication required", login: "/login" });
    }
    if (path.startsWith("/api/")) {
      if (limited(req, reply, limiters.apiPerUser, email, "apiPerUser", false)) return reply;
      if (req.method === "POST" && HEAVY_PATHS.has(path) && limited(req, reply, limiters.heavyPerUser, email, "heavyPerUser", false)) return reply;
    }
  });

  // ── audit trail of state-changing calls ──
  app.addHook("onResponse", async (req, reply) => {
    const path = pathOf(req.url);
    const email = signedIn.get(req);
    if (!email || req.method !== "POST" || !path.startsWith("/api/") || UNAUDITED_POSTS.has(path)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const detail = sanitizeLabel(body.decision) ?? sanitizeLabel(body.key) ?? sanitizeLabel(body.scenario) ?? sanitizeLabel(body.name);
    record(req, { kind: "action", email, path, status: reply.statusCode, detail });
  });

  // ── pages ──
  app.get("/login", async (req, reply) => {
    if (signedIn.get(req)) return redirect(reply, "/");
    const q = req.query as { e?: string; out?: string };
    return loginWith(reply, { error: q.e ? LOGIN_ERRORS[q.e] : undefined, notice: q.out ? "You're signed out." : undefined });
  });

  app.get("/auth/me", async (req, reply) => {
    const email = signedIn.get(req);
    if (!email) return reply.code(401).send({ error: "authentication required" });
    return { email, admin: isAdmin(email) };
  });

  const logout = async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
    const email = signedIn.get(req);
    if (email) record(req, { kind: "logout", email });
    reply.header("set-cookie", clearCookie(SESSION_COOKIE, { secure: secure(req) }));
    return redirect(reply, "/login?out=1");
  };
  app.get("/auth/logout", logout);
  app.post("/auth/logout", logout);

  // ── Google ──
  app.get("/auth/google", async (req, reply) => {
    if (limited(req, reply, limiters.authPerIp, req.ip, "authPerIp", true)) return reply;
    if (!config.google) return redirect(reply, "/login?e=google_off");
    const state = randomId();
    const cookie = signToken({ purpose: "oauth_state", state, exp: now() + STATE_TTL_MS }, config.secret);
    reply.header("set-cookie", serializeCookie(STATE_COOKIE, cookie, { maxAgeSec: STATE_TTL_MS / 1000, path: "/auth", secure: secure(req) }));
    return redirect(reply, googleAuthUrl({ clientId: config.google.clientId, redirectUri: `${baseUrl(req)}/auth/google/callback`, state }));
  });

  app.get("/auth/google/callback", async (req, reply) => {
    if (limited(req, reply, limiters.authPerIp, req.ip, "authPerIp", true)) return reply;
    if (!config.google) return redirect(reply, "/login?e=google_off");
    const q = req.query as { code?: string; state?: string; error?: string };
    reply.header("set-cookie", clearCookie(STATE_COOKIE, { path: "/auth", secure: secure(req) }));
    if (q.error) return redirect(reply, "/login?e=google_cancelled");
    const saved = verifyToken(parseCookies(req.headers.cookie)[STATE_COOKIE], config.secret, "oauth_state", now());
    if (!saved || typeof q.state !== "string" || typeof saved.state !== "string" || !safeEqual(q.state, saved.state)) {
      record(req, { kind: "login_denied", method: "google", detail: "bad_state" });
      return redirect(reply, "/login?e=google_state");
    }
    if (typeof q.code !== "string" || !q.code) return redirect(reply, "/login?e=google_failed");
    const result = await exchangeGoogleCode({
      code: q.code, clientId: config.google.clientId, clientSecret: config.google.clientSecret,
      redirectUri: `${baseUrl(req)}/auth/google/callback`, fetchImpl, nowMs: now(),
    });
    if ("error" in result) {
      record(req, { kind: "login_denied", method: "google", detail: result.error });
      return redirect(reply, "/login?e=google_failed");
    }
    if (!isAllowed(result.email, config.allowlist)) {
      record(req, { kind: "login_denied", method: "google", email: result.email, detail: "not_on_allowlist" });
      return loginWith(reply, { error: `${result.email} isn't on the access list for this demo. Ask the owner to add you.` }, 403);
    }
    return startSession(req, reply, result.email, "google");
  });

  // ── emailed one-time link ──
  app.post("/auth/email", async (req, reply) => {
    if (!mailer) return loginWith(reply, { error: "Email sign-in isn't set up on this server." }, 404);
    if (limited(req, reply, limiters.linkPerIp, req.ip, "linkPerIp", true)) return reply;
    const raw = (req.body as { email?: unknown } | undefined)?.email;
    const email = normalizeEmail(raw);
    if (!email) return loginWith(reply, { error: "Enter a valid email address.", emailValue: typeof raw === "string" ? raw.slice(0, 254) : "" }, 400);
    if (limited(req, reply, limiters.linkPerEmail, email, "linkPerEmail", true)) return reply;
    if (!isAllowed(email, config.allowlist)) {
      record(req, { kind: "link_denied", email, method: "email" });
      return html(reply, checkEmailPage(email, LINK_TTL_MINUTES)); // same answer either way: no allowlist probing
    }
    if (limited(req, reply, limiters.linkGlobal, "*", "linkGlobal", true)) return reply;
    const token = signToken({ purpose: "email_link", email, jti: randomId(), exp: now() + LINK_TTL_MINUTES * 60_000 }, config.secret);
    const link = `${baseUrl(req)}/auth/email/verify?token=${encodeURIComponent(token)}`;
    try {
      await mailer.send({ to: email, ...signInEmail(link, LINK_TTL_MINUTES) });
      record(req, { kind: "link_requested", email, method: "email" });
    } catch (err) {
      record(req, { kind: "link_requested", email, method: "email", detail: "send_failed" });
      app.log.error({ err }, "sign-in email could not be sent");
    }
    return html(reply, checkEmailPage(email, LINK_TTL_MINUTES));
  });

  const linkPayload = (token: unknown): { email: string; jti: string; exp: number } | undefined => {
    const p = verifyToken(token, config.secret, "email_link", now());
    const email = p ? normalizeEmail(p.email) : undefined;
    if (!p || !email || typeof p.jti !== "string" || usedLinks.has(p.jti)) return undefined;
    return { email, jti: p.jti, exp: p.exp };
  };

  // GET only shows a button: mail scanners that open links can't use them up.
  app.get("/auth/email/verify", async (req, reply) => {
    if (limited(req, reply, limiters.authPerIp, req.ip, "authPerIp", true)) return reply;
    const token = (req.query as { token?: string }).token;
    const p = linkPayload(token);
    if (!p) return redirect(reply, "/login?e=link_invalid");
    return html(reply, confirmLinkPage(String(token), p.email));
  });

  app.post("/auth/email/verify", async (req, reply) => {
    if (limited(req, reply, limiters.authPerIp, req.ip, "authPerIp", true)) return reply;
    const p = linkPayload((req.body as { token?: unknown } | undefined)?.token);
    if (!p) {
      record(req, { kind: "login_denied", method: "email", detail: "link_invalid" });
      return redirect(reply, "/login?e=link_invalid");
    }
    for (const [jti, exp] of usedLinks) if (exp <= now()) usedLinks.delete(jti);
    usedLinks.set(p.jti, p.exp);
    if (!isAllowed(p.email, config.allowlist)) {
      record(req, { kind: "login_denied", method: "email", email: p.email, detail: "not_on_allowlist" });
      return loginWith(reply, { error: `${p.email} isn't on the access list for this demo.` }, 403);
    }
    return startSession(req, reply, p.email, "email");
  });

  // ── activity ──
  app.post("/api/activity/view", async (req, reply) => {
    const email = signedIn.get(req)!;
    const body = (req.body ?? {}) as { screen?: unknown; detail?: unknown };
    const screen = sanitizeLabel(body.screen);
    if (!screen) return reply.code(400).send({ error: "screen required" });
    if (limiters.viewsPerUser.hit(email, now()).allowed) record(req, { kind: "view", email, screen, detail: sanitizeLabel(body.detail) });
    return reply.code(204).send();
  });

  const requireAdmin = (req: FastifyRequest, reply: FastifyReply): string | undefined => {
    const email = signedIn.get(req);
    if (email && isAdmin(email)) return email;
    reply.code(403).send({ error: "admins only" });
    return undefined;
  };

  app.get("/api/admin/activity", async (req, reply) => {
    if (!requireAdmin(req, reply)) return reply;
    const q = req.query as { email?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit) || 500, 1), 5000);
    return { since, users: activity.users(), events: activity.recent(limit, { email: normalizeEmail(q.email) }) };
  });

  app.get("/admin/activity", async (req, reply) => {
    const viewer = requireAdmin(req, reply);
    if (!viewer) return reply;
    return html(reply, activityPage({ users: activity.users(), events: activity.recent(500), viewer, since }));
  });

  return { activity, since };
}
