/** Server-rendered pages for sign-in and the admin Activity view. Self-contained (no external assets). */
import type { ActivityEvent, UserSummary } from "./activity-log.js";

export const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STYLE = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0d1117;color:#e6edf3;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.card{width:min(420px,92vw);background:#161b22;border:1px solid #30363d;border-radius:14px;padding:32px}
.brand{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#f28b25;font-weight:700}
h1{font-size:22px;margin:6px 0 18px}p{color:#9da7b3;margin:0 0 16px}
a.btn,button{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;padding:12px 16px;border-radius:9px;border:1px solid #30363d;background:#21262d;color:#e6edf3;font:600 15px system-ui,sans-serif;cursor:pointer;text-decoration:none}
a.btn:hover,button:hover{border-color:#f28b25}button.primary{background:#f28b25;border-color:#f28b25;color:#111}
input{width:100%;padding:11px 12px;border-radius:9px;border:1px solid #30363d;background:#0d1117;color:#e6edf3;font:15px system-ui,sans-serif;margin:0 0 10px}
.or{display:flex;align-items:center;gap:10px;color:#6e7681;font-size:12px;margin:18px 0}.or:before,.or:after{content:"";flex:1;border-top:1px solid #30363d}
.msg{padding:10px 12px;border-radius:9px;margin:0 0 16px;font-size:14px}.err{background:#3d1d1f;color:#ffb3b3}.ok{background:#12301e;color:#8fe0a8}
.fine{font-size:12px;color:#6e7681;margin:18px 0 0}`;

function shell(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}

const G_LOGO = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

export function loginPage(opts: { google: boolean; email: boolean; error?: string | undefined; notice?: string | undefined; emailValue?: string | undefined }): string {
  const parts: string[] = [`<div class="card"><div class="brand">Operations Control Tower</div><h1>Sign in</h1>`];
  if (opts.error) parts.push(`<div class="msg err">${esc(opts.error)}</div>`);
  if (opts.notice) parts.push(`<div class="msg ok">${esc(opts.notice)}</div>`);
  if (opts.google) parts.push(`<a class="btn" href="/auth/google">${G_LOGO}<span>Continue with Google</span></a>`);
  if (opts.google && opts.email) parts.push(`<div class="or">or</div>`);
  if (opts.email) {
    parts.push(`<form method="post" action="/auth/email"><input type="email" name="email" required autocomplete="email" placeholder="you@company.com" value="${esc(opts.emailValue ?? "")}" aria-label="Work email"><button class="primary" type="submit">Email me a sign-in link</button></form>`);
  }
  if (!opts.google && !opts.email) parts.push(`<p>Sign-in isn't configured on this server yet. Ask the owner to set up Google sign-in or email links.</p>`);
  parts.push(`<p class="fine">Access is limited to approved addresses. Sign-ins and pages visited are logged.</p></div>`);
  return shell("Sign in · Control Tower", parts.join(""));
}

export function checkEmailPage(email: string, minutes: number): string {
  return shell("Check your email · Control Tower", `<div class="card"><div class="brand">Operations Control Tower</div><h1>Check your email</h1><p>If <b>${esc(email)}</b> is on the access list, a sign-in link is on its way. It works once and expires in ${minutes} minutes.</p><a class="btn" href="/login">Back to sign in</a></div>`);
}

/** The emailed link lands here; the POST does the sign-in, so mail scanners that prefetch links can't use it up. */
export function confirmLinkPage(token: string, email: string): string {
  return shell("Finish signing in · Control Tower", `<div class="card"><div class="brand">Operations Control Tower</div><h1>Finish signing in</h1><p>Continue as <b>${esc(email)}</b>.</p><form method="post" action="/auth/email/verify"><input type="hidden" name="token" value="${esc(token)}"><button class="primary" type="submit">Continue to the Control Tower</button></form></div>`);
}

export function tooManyPage(retryAfterSec: number): string {
  const wait = retryAfterSec >= 120 ? `${Math.ceil(retryAfterSec / 60)} minutes` : `${retryAfterSec} seconds`;
  return shell("Slow down · Control Tower", `<div class="card"><div class="brand">Operations Control Tower</div><h1>Too many attempts</h1><p>Please wait ${wait} and try again.</p><a class="btn" href="/login">Back to sign in</a></div>`);
}

const KIND_LABEL: Record<string, string> = {
  login: "Signed in", login_denied: "Sign-in refused", link_requested: "Link emailed", link_denied: "Link refused (not on list)",
  logout: "Signed out", view: "Viewed", action: "Action", rate_limited: "Rate limited",
};

export function activityPage(opts: { users: UserSummary[]; events: ActivityEvent[]; viewer: string; since: string }): string {
  const t = (iso: string): string => esc(iso.replace("T", " ").replace(/\.\d+Z$/, "Z"));
  const userRows = opts.users.map((u) => `<tr><td>${esc(u.email)}</td><td>${u.logins}</td><td>${esc(u.methods.join(", "))}</td><td>${u.views}</td><td>${u.actions}</td><td>${esc(u.lastScreen ?? "")}</td><td>${t(u.lastSeen)}</td></tr>`).join("");
  const eventRows = opts.events.map((e) => {
    const what = e.kind === "view" ? `${e.screen ?? ""}${e.detail ? ` · ${e.detail}` : ""}` : e.kind === "action" ? `${e.path ?? ""}${e.detail ? ` · ${e.detail}` : ""} → ${e.status ?? ""}` : [e.method, e.detail, e.path].filter(Boolean).join(" · ");
    return `<tr class="k-${esc(e.kind)}"><td>${t(e.at)}</td><td>${esc(e.email ?? "—")}</td><td>${esc(KIND_LABEL[e.kind] ?? e.kind)}</td><td>${esc(what)}</td><td>${esc(e.ip ?? "")}</td></tr>`;
  }).join("");
  const css = `body{display:block;padding:28px}main{max-width:1200px;margin:auto}table{width:100%;border-collapse:collapse;margin:0 0 28px;font-size:13px}th,td{text-align:left;padding:7px 9px;border-bottom:1px solid #30363d;vertical-align:top}th{color:#9da7b3;font-weight:600}h2{font-size:16px;margin:24px 0 8px}.k-login_denied td,.k-link_denied td,.k-rate_limited td{color:#ffb3b3}.k-login td{color:#8fe0a8}.top{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap}.top a{color:#f28b25}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Activity · Control Tower</title><style>${STYLE}${css}</style></head><body><main>
<div class="top"><div class="brand">Operations Control Tower</div><h1 style="margin:0">Activity</h1><span class="fine" style="margin:0">Signed in as ${esc(opts.viewer)} · since ${t(opts.since)} (server start) · <a href="/">Back to the console</a> · <a href="/api/admin/activity">JSON</a></span></div>
<p class="fine">This view resets when the server restarts or the free plan sleeps. Every event is also written to the server logs (Render → Logs, search <code>activity</code>).</p>
<h2>People</h2><table><tr><th>Email</th><th>Sign-ins</th><th>Method</th><th>Screens viewed</th><th>Actions</th><th>Last screen</th><th>Last seen (UTC)</th></tr>${userRows || `<tr><td colspan="7">No sign-ins yet.</td></tr>`}</table>
<h2>Recent events</h2><table><tr><th>Time (UTC)</th><th>Who</th><th>Event</th><th>Detail</th><th>IP</th></tr>${eventRows || `<tr><td colspan="5">Nothing yet.</td></tr>`}</table>
</main></body></html>`;
}
