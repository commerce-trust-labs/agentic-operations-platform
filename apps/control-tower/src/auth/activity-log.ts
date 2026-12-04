/**
 * Who signed in, which screens they opened, what they did. Every event goes
 * to the sink (structured server logs, which Render keeps) and into a bounded
 * in-memory buffer that the admin Activity page reads. The buffer empties on
 * restart or a free-plan sleep; the logs (and the optional Slack sign-in
 * notices) are the durable record.
 */
export type ActivityKind =
  | "login"          // signed in (method: google | email)
  | "login_denied"   // Google account or link not on the allowlist / invalid
  | "link_requested" // sign-in link emailed to an allowlisted address
  | "link_denied"    // sign-in link asked for an address not on the allowlist
  | "logout"
  | "view"           // a screen opened in the UI
  | "action"         // a state-changing API call (trigger, approve, reset, …)
  | "rate_limited";

export type LoginMethod = "google" | "email";

export interface ActivityEvent {
  at: string;
  kind: ActivityKind;
  email?: string | undefined;
  method?: LoginMethod | undefined;
  screen?: string | undefined;
  detail?: string | undefined;
  path?: string | undefined;
  status?: number | undefined;
  ip?: string | undefined;
}

export interface UserSummary {
  email: string;
  logins: number;
  views: number;
  actions: number;
  firstSeen: string;
  lastSeen: string;
  lastScreen?: string | undefined;
  methods: LoginMethod[];
}

const SCREEN_SHAPE = /^[a-z0-9][a-z0-9 _\-:./#]{0,63}$/i;

/** A screen or detail label from the browser, or undefined if it doesn't look like one. */
export function sanitizeLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  return SCREEN_SHAPE.test(value) ? value : undefined;
}

export class ActivityLog {
  private readonly events: ActivityEvent[] = [];
  private readonly capacity: number;

  constructor(private readonly opts: { capacity?: number; sink?: (e: ActivityEvent) => void } = {}) {
    this.capacity = opts.capacity ?? 5000;
  }

  record(event: ActivityEvent): void {
    this.events.push(event);
    if (this.events.length > this.capacity) this.events.splice(0, this.events.length - this.capacity);
    try {
      this.opts.sink?.(event);
    } catch {
      // Observability must never break a request.
    }
  }

  /** Newest first. */
  recent(limit = 200, filter: { email?: string | undefined; kind?: ActivityKind | undefined } = {}): ActivityEvent[] {
    const out: ActivityEvent[] = [];
    for (let i = this.events.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.events[i]!;
      if (filter.email && e.email !== filter.email) continue;
      if (filter.kind && e.kind !== filter.kind) continue;
      out.push(e);
    }
    return out;
  }

  /** One row per signed-in user, most recently active first. */
  users(): UserSummary[] {
    const byEmail = new Map<string, UserSummary>();
    for (const e of this.events) {
      if (!e.email || (e.kind !== "login" && e.kind !== "view" && e.kind !== "action" && e.kind !== "logout")) continue;
      let u = byEmail.get(e.email);
      if (!u) {
        u = { email: e.email, logins: 0, views: 0, actions: 0, firstSeen: e.at, lastSeen: e.at, methods: [] };
        byEmail.set(e.email, u);
      }
      u.lastSeen = e.at;
      if (e.kind === "login") {
        u.logins += 1;
        if (e.method && !u.methods.includes(e.method)) u.methods.push(e.method);
      } else if (e.kind === "view") {
        u.views += 1;
        u.lastScreen = e.screen;
      } else if (e.kind === "action") {
        u.actions += 1;
      }
    }
    return [...byEmail.values()].sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0));
  }

  get size(): number {
    return this.events.length;
  }
}
