/**
 * Sends the one-time sign-in link. Uses Resend's HTTP API (no SDK, no SMTP).
 * Note: until you verify a sending domain in Resend, its shared
 * `onboarding@resend.dev` sender only delivers to your own Resend account
 * address; verify a domain to email anyone else on the allowlist.
 */
import type { FetchLike } from "./google-oidc.js";

export const RESEND_URL = "https://api.resend.com/emails";
export const DEFAULT_EMAIL_FROM = "AOP Control Tower <onboarding@resend.dev>";

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export function resendSender(opts: { apiKey: string; from: string; fetchImpl: FetchLike }): EmailSender {
  return {
    async send(message) {
      const res = await opts.fetchImpl(RESEND_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: opts.from, to: [message.to], subject: message.subject, html: message.html, text: message.text }),
      });
      if (!res.ok) throw new Error(`email provider returned ${res.status}`);
    },
  };
}

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function signInEmail(link: string, minutes: number): Omit<EmailMessage, "to"> {
  const href = escapeHtml(link);
  return {
    subject: "Your sign-in link for the AOP Control Tower",
    text: `Sign in to the AOP Control Tower:\n\n${link}\n\nThe link works once and expires in ${minutes} minutes. If you didn't ask for it, ignore this email.`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1b1f24">
<h2 style="margin:0 0 12px">Sign in to the AOP Control Tower</h2>
<p>Click the button to finish signing in. The link works once and expires in ${minutes} minutes.</p>
<p style="margin:24px 0"><a href="${href}" style="background:#f28b25;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">Sign in</a></p>
<p style="color:#57606a;font-size:13px">If you didn't ask for this, you can ignore this email.</p></div>`,
  };
}
