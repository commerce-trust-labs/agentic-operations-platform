/**
 * Sign-in configuration, read from the environment.
 *
 *   AOP_ALLOWED_EMAILS    who may sign in: emails and/or @domains (see allowlist.ts)
 *   AOP_ADMIN_EMAILS      who may open the Activity page (defaults to the exact
 *                         addresses in AOP_ALLOWED_EMAILS, never whole domains)
 *   AOP_AUTH_SECRET       signs session cookies and sign-in links (random per
 *                         boot when unset, which signs everyone out on restart)
 *   AOP_SESSION_HOURS     session length, default 12
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET   enable "Sign in with Google"
 *   RESEND_API_KEY        enables emailed sign-in links
 *   AOP_EMAIL_FROM        sender, default "AOP Control Tower <onboarding@resend.dev>"
 *   AOP_PUBLIC_URL        public base URL (Render sets RENDER_EXTERNAL_URL itself)
 *   AOP_ACTIVITY_SLACK_CHANNEL   optional: post sign-ins to this Slack channel
 *
 * Sign-in is required when AOP_ALLOWED_EMAILS is set, on Render (RENDER=true),
 * or with AOP_AUTH_REQUIRED=true. It fails closed: required but with an empty
 * allowlist, nobody can get in. Locally, with none of those set, it's open.
 */
import { randomBytes } from "node:crypto";
import { isAllowlistEmpty, parseAllowlist, type Allowlist } from "./allowlist.js";
import { DEFAULT_EMAIL_FROM } from "./email-sender.js";

export interface AuthConfig {
  secret: string;
  secretIsEphemeral: boolean;
  allowlist: Allowlist;
  admins: Allowlist;
  sessionTtlMs: number;
  publicUrl?: string | undefined;
  secureCookies: boolean;
  google?: { clientId: string; clientSecret: string } | undefined;
  email?: { apiKey: string; from: string } | undefined;
  activitySlackChannel?: string | undefined;
}

type Env = Record<string, string | undefined>;
const val = (env: Env, key: string): string | undefined => {
  const v = env[key]?.trim();
  return v ? v : undefined;
};

export function authConfigFromEnv(env: Env, makeSecret: () => string = () => randomBytes(32).toString("hex")): AuthConfig | undefined {
  const allowlist = parseAllowlist(env.AOP_ALLOWED_EMAILS);
  const required = !isAllowlistEmpty(allowlist) || val(env, "AOP_ALLOWED_EMAILS") !== undefined || env.RENDER === "true" || env.AOP_AUTH_REQUIRED === "true";
  if (!required) return undefined;

  const configuredSecret = val(env, "AOP_AUTH_SECRET");
  const adminsRaw = val(env, "AOP_ADMIN_EMAILS");
  const admins = adminsRaw ? { emails: parseAllowlist(adminsRaw).emails, domains: new Set<string>() } : { emails: allowlist.emails, domains: new Set<string>() };
  const hours = Number(val(env, "AOP_SESSION_HOURS") ?? 12);
  const publicUrl = (val(env, "AOP_PUBLIC_URL") ?? val(env, "RENDER_EXTERNAL_URL"))?.replace(/\/+$/, "");
  const clientId = val(env, "GOOGLE_CLIENT_ID");
  const clientSecret = val(env, "GOOGLE_CLIENT_SECRET");
  const apiKey = val(env, "RESEND_API_KEY");

  return {
    secret: configuredSecret ?? makeSecret(),
    secretIsEphemeral: !configuredSecret,
    allowlist,
    admins,
    sessionTtlMs: (Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 30) : 12) * 3_600_000,
    publicUrl,
    secureCookies: publicUrl ? publicUrl.startsWith("https://") : false,
    google: clientId && clientSecret ? { clientId, clientSecret } : undefined,
    email: apiKey ? { apiKey, from: val(env, "AOP_EMAIL_FROM") ?? DEFAULT_EMAIL_FROM } : undefined,
    activitySlackChannel: val(env, "AOP_ACTIVITY_SLACK_CHANNEL"),
  };
}

/** One-line startup summary for the server log (no secrets, no addresses). */
export function describeAuth(config: AuthConfig | undefined): string {
  if (!config) return "Access: open (local). Set AOP_ALLOWED_EMAILS to require sign-in.";
  const methods = [config.google ? "Google" : undefined, config.email ? "email link" : undefined].filter(Boolean).join(" + ") || "NO sign-in method configured";
  const who = `${config.allowlist.emails.size} address(es), ${config.allowlist.domains.size} domain(s)`;
  const warn = isAllowlistEmpty(config.allowlist) ? " WARNING: the allowlist is empty, so nobody can sign in." : "";
  const eph = config.secretIsEphemeral ? " AOP_AUTH_SECRET unset: sessions end on restart." : "";
  return `Access: sign-in required via ${methods}; allowlist ${who}.${warn}${eph}`;
}
