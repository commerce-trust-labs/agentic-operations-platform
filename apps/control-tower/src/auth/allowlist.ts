/**
 * Who may sign in. The allowlist comes from one env var (AOP_ALLOWED_EMAILS):
 * a comma-, space- or newline-separated list of exact addresses
 * (`ana@example.com`) and whole domains (`@example.com`, or `*@example.com`).
 * A domain entry matches that exact domain only, not its subdomains.
 */
export interface Allowlist {
  readonly emails: ReadonlySet<string>;
  readonly domains: ReadonlySet<string>;
}

const EMAIL_SHAPE = /^[^\s@<>()",;]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const DOMAIN_SHAPE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Trimmed, lower-cased address, or undefined when it isn't plausibly an email. */
export function normalizeEmail(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_SHAPE.test(email)) return undefined;
  return email;
}

export function parseAllowlist(raw: string | undefined): Allowlist {
  const emails = new Set<string>();
  const domains = new Set<string>();
  for (const entry of (raw ?? "").split(/[\s,;]+/)) {
    const value = entry.trim().toLowerCase();
    if (!value) continue;
    const domain = value.startsWith("*@") ? value.slice(2) : value.startsWith("@") ? value.slice(1) : undefined;
    if (domain !== undefined) {
      if (DOMAIN_SHAPE.test(domain)) domains.add(domain);
      continue;
    }
    const email = normalizeEmail(value);
    if (email) emails.add(email);
  }
  return { emails, domains };
}

export function isAllowlistEmpty(list: Allowlist): boolean {
  return list.emails.size === 0 && list.domains.size === 0;
}

export function isAllowed(rawEmail: unknown, list: Allowlist): boolean {
  const email = normalizeEmail(rawEmail);
  if (!email) return false;
  if (list.emails.has(email)) return true;
  return list.domains.has(email.slice(email.lastIndexOf("@") + 1));
}
