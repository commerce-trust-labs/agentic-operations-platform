/**
 * The Control Tower demo server — HTTP + SSE + Slack wiring (transport and
 * bootstrap; excluded from unit coverage, same rationale as apps/api's
 * index and the Prisma repositories). Every piece of decision logic it
 * calls — the store, controller, decision registry, SSE encoders, Slack
 * signature verification, interaction parsing, principal mapping — is
 * covered on its own. This file only plumbs those together and moves bytes.
 *
 * Endpoints:
 *   GET  /                          the single-page Control Tower UI
 *   GET  /api/stream                Server-Sent Events: snapshot + live deltas
 *   POST /api/trigger               start a scenario (also the incident webhook)
 *   POST /api/incidents/:id/decision   approve/reject from the UI
 *   POST /slack/events              Slack Events API (a message opens an incident)
 *   POST /slack/interactions        Slack Approve/Reject button callbacks
 *   GET  /healthz
 *
 * With config.auth set, every route except /healthz, the two Slack callbacks
 * and the sign-in pages needs a signed-in, allowlisted user (Google or an
 * emailed link), API calls are rate-limited, and sign-ins, screens viewed and
 * actions are recorded (see auth/register-auth.ts).
 */
import { readFileSync, statSync, createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { Controller, type TriggerContext } from "./controller.js";
import { DecisionRegistry } from "./decision-registry.js";
import { IncidentStore } from "./incident-store.js";
import { seedHistory } from "./history.js";
import { encodeSse, heartbeat, incidentMessage, snapshotMessage } from "./sse.js";
import { scenarioKeyFromText } from "./scenarios.js";
import { Presenter } from "./engine/presenter.js";
import { runScenario } from "./engine/run-scenario.js";
import { createSlackClient, type SlackClient } from "./slack/slack-client.js";
import { verifySlackSignature } from "./slack/verify-signature.js";
import { parseInteractionPayload } from "./slack/parse-interaction.js";
import { parseUserMap, resolvePrincipal } from "./slack/principal-map.js";
import { CustomerDomainClient } from "./customer-domain-client.js";
import { OnboardingStore, validateOnboarding, type OnboardedAppInput } from "./onboarding-store.js";
import type { AuthConfig } from "./auth/config.js";
import { registerAuth, type AuthDeps } from "./auth/register-auth.js";

export interface ServerConfig {
  slackBotToken?: string | undefined;
  slackSigningSecret?: string | undefined;
  slackChannel?: string | undefined;
  slackUserMap?: string | undefined;
  slackCallbackUrl?: string | undefined;
  onboardingPath?: string | undefined;
  logger?: boolean | undefined;
  /** Sign-in, rate limits and activity tracking. Unset = open (local dev). */
  auth?: AuthConfig | undefined;
  /** Test seams for auth (clock, fetch, email sender). */
  authDeps?: AuthDeps | undefined;
}

// The operating-procedure contract the P1 run actually matches and obeys,
// framed for the customer-profile/wallet target. Mirrors the fields the
// runtime enforces (required context, mandatory checks, allowed action, the
// R2→approval rule, and the budget ceiling) so the guided walkthrough shows
// the real wired SOP rather than narration.
const WIRED_OPC = {
  opc_id: "opc_profile_db_latency_cascade",
  version: "1.0.0",
  name: "Customer profile DB latency cascade",
  status: "published",
  match: { severities: ["P1"], applications: ["customer-profile-service", "wallet-service"], categories: ["latency-cascade"] },
  required_context: [
    { context_type: "application", operation: "get_state", required: true },
    { context_type: "cache", operation: "get_state", required: true },
    { context_type: "dependency", operation: "wallet_authorization_errors", required: true },
    { context_type: "customer_impact", operation: "sampled_probes", required: true },
  ],
  investigation: { objective: "isolate the failing dependency and pick a registered remediation", required_checks: ["query_logs", "dependency_trace"], max_hypotheses: 3 },
  actions: { allowed_action_refs: ["remediate_profile_db_cache"] },
  risk: { class: "R2", environment: "prod" },
  approval: { required_above: "R1", route: "senior_oncall", separation_of_duties: true },
  verification: { checks: ["wallet_authorization_probes", "cache_hit_rate", "profile_p95"] },
  budget: { max_investigation_tokens: 10_000, max_planning_tokens: 5_000, on_exceeded: "ESCALATE" },
} as const;

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "..", "public");
const INDEX_HTML = join(PUBLIC_DIR, "index.html");
const ASSETS_DIR = join(PUBLIC_DIR, "assets");
const ASSET_CONTENT_TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".woff": "font/woff",
};

interface RawBodyRequest extends FastifyRequest {
  rawBody?: string;
}

export function buildServer(config: ServerConfig = {}): FastifyInstance {
  // Behind Render's proxy, trust X-Forwarded-For/-Proto so rate limits and the
  // activity log see the client's IP and cookies are marked Secure.
  const app = Fastify({ logger: config.logger ?? false, trustProxy: Boolean(config.auth) });

  const store = new IncidentStore();
  const sseClients = new Set<{ write: (chunk: string) => void }>();
  const decisions = new DecisionRegistry();
  const slack: SlackClient = createSlackClient(config.slackBotToken);
  if (config.auth) {
    const activityChannel = config.auth.activitySlackChannel;
    registerAuth(app, config.auth, {
      ...(activityChannel && slack.enabled
        ? {
            notify: (e) => {
              const text = e.kind === "login"
                ? `:key: ${e.email} signed in to the Control Tower (${e.method === "google" ? "Google" : "email link"})`
                : `:no_entry: Sign-in refused${e.email ? ` for ${e.email}` : ""} (${e.detail ?? "denied"})`;
              void slack.postMessage({ channel: activityChannel, text }).catch(() => undefined);
            },
          }
        : {}),
      ...config.authDeps,
    });
  }
  const userMap = parseUserMap(config.slackUserMap);
  const now = (): Date => new Date();
  seedHistory(store, now());   // past tickets so the home board isn't empty
  const customerDomain = new CustomerDomainClient();
  const onboarding = new OnboardingStore(config.onboardingPath ?? join(process.cwd(), ".local", "onboarding.json"), now);
  let demoPlaybackDelayMs = 1200;

  // The real engine runner: build a Presenter that fans out to the store
  // (UI over SSE) and Slack, then run the governed pipeline. Fire-and-forget.
  const run = (ctx: TriggerContext): void => {
    const presenter = new Presenter({
      incidentId: ctx.incidentId,
      store,
      slack,
      channel: ctx.slackChannel ?? config.slackChannel,
      threadTs: ctx.slackThreadTs,
      now,
      pacingMs: ctx.paced ? () => demoPlaybackDelayMs : undefined,
    });
    void runScenario({ scene: ctx.scenario.scene, incidentId: ctx.incidentId, store, decisions, presenter, now, customerDomain });
  };

  const controller = new Controller({ store, decisions, run, now });

  // Slack listener health, surfaced to the UI's listener card. Events API is
  // the primary, event-driven path; a heartbeat timestamp lets the UI show
  // liveness. (A periodic reconciliation poll for missed-event detection is
  // the documented production next step.)
  let lastSlackEventAt: string | undefined;
  const listenerHealth = (): Record<string, unknown> => ({
    enabled: slack.enabled,
    inboundReady: slack.enabled && Boolean(config.slackCallbackUrl),
    channel: config.slackChannel ?? null,
    mode: slack.enabled ? (config.slackCallbackUrl ? "Events API + interactive callbacks" : "Outbound messages only") : "Simulator",
    approvalCallbacks: config.slackCallbackUrl ? "Configured" : "Public callback URL required",
    verification: config.slackSigningSecret ? "Signature valid" : "unverified",
    lastEventAt: lastSlackEventAt ?? null,
    heartbeatAt: now().toISOString(),
  });

  // Capture raw bodies so Slack signatures can be verified over exact bytes.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body: string, done) => {
    (req as RawBodyRequest).rawBody = body;
    try {
      done(null, body.length ? JSON.parse(body) : {});
    } catch (err) {
      done(err as Error, undefined);
    }
  });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (req, body: string, done) => {
    (req as RawBodyRequest).rawBody = body;
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });

  app.get("/", async (_req, reply) => {
    reply.header("content-type", "text/html; charset=utf-8");
    reply.header("cache-control", "no-store");
    return readFileSync(INDEX_HTML, "utf8");
  });

  // Serve static demo assets (e.g. the hero mission video) from public/assets.
  // Minimal and dependency-free: path-traversal guarded and range-aware so
  // browsers (Safari especially) can stream/seek video.
  app.get("/assets/*", async (req, reply) => {
    const rel = normalize((req.params as { "*": string })["*"]).replace(/^(\.\.(\/|\\|$))+/, "");
    const filePath = join(ASSETS_DIR, rel);
    if (!filePath.startsWith(ASSETS_DIR)) return reply.code(403).send({ error: "forbidden" });
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      return reply.code(404).send({ error: "asset_not_found" });
    }
    if (!stat.isFile()) return reply.code(404).send({ error: "asset_not_found" });
    const type = ASSET_CONTENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
    reply.header("content-type", type);
    reply.header("accept-ranges", "bytes");
    reply.header("cache-control", "public, max-age=3600");
    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Number(match[2]) : stat.size - 1;
        if (start >= stat.size || end >= stat.size || start > end) {
          reply.header("content-range", `bytes */${stat.size}`);
          return reply.code(416).send();
        }
        reply.code(206);
        reply.header("content-range", `bytes ${start}-${end}/${stat.size}`);
        reply.header("content-length", end - start + 1);
        return reply.send(createReadStream(filePath, { start, end }));
      }
    }
    reply.header("content-length", stat.size);
    return reply.send(createReadStream(filePath));
  });

  app.get("/healthz", async () => ({ ok: true, slack: slack.enabled }));

  app.get("/api/customer-domain", async () => customerDomain.health());
  // Live sample-service metrics + a "prime to baseline" reset, so the guided
  // walkthrough can show the real service moving (not a scripted mock).
  app.get("/api/customer-domain/status", async () => {
    try { return { ok: true, snapshot: await customerDomain.status() }; }
    catch (err) { return { ok: false, error: (err as Error).message }; }
  });
  app.post("/api/customer-domain/reset", async () => {
    try { return { ok: true, snapshot: await customerDomain.reset() }; }
    catch (err) { return { ok: false, error: (err as Error).message }; }
  });
  // The wired operating-procedure contract the P1 run matches and obeys —
  // surfaced so the walkthrough shows the real SOP, not prose.
  app.get("/api/opc", async () => WIRED_OPC);

  app.get("/api/onboarding/apps", async () => ({ apps: onboarding.list() }));
  app.get("/api/onboarding/apps/:id", async (req, reply) => {
    const appConfig = onboarding.get((req.params as { id: string }).id);
    return appConfig ?? reply.code(404).send({ error: "application_not_found" });
  });
  app.post("/api/onboarding/apps", async (req, reply) => {
    const input = (req.body ?? {}) as OnboardedAppInput;
    const validation = validateOnboarding(input);
    if (!validation.ok) return reply.code(400).send({ error: "invalid_onboarding_config", issues: validation.issues });
    return reply.code(201).send({ app: onboarding.upsert(input) });
  });
  app.put("/api/onboarding/apps/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!onboarding.get(id)) return reply.code(404).send({ error: "application_not_found" });
    const input = { ...((req.body ?? {}) as OnboardedAppInput), id };
    const validation = validateOnboarding(input);
    if (!validation.ok) return reply.code(400).send({ error: "invalid_onboarding_config", issues: validation.issues });
    return { app: onboarding.upsert(input) };
  });

  // Listener health for the UI's "Slack listener" card.
  app.get("/api/listener", async () => listenerHealth());

  app.get("/api/playback", async () => ({ delayMs: demoPlaybackDelayMs }));
  app.post("/api/playback", async (req) => {
    const body = (req.body ?? {}) as { delayMs?: number };
    if (Number.isFinite(body.delayMs)) {
      demoPlaybackDelayMs = Math.max(150, Math.min(3000, Math.round(body.delayMs!)));
    }
    return { delayMs: demoPlaybackDelayMs };
  });

  // ── SSE stream ──
  app.get("/api/stream", (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.write(encodeSse(snapshotMessage(store.list())));
    sseClients.add(reply.raw);
    const unsubscribe = store.subscribe((incident) => {
      reply.raw.write(encodeSse(incidentMessage(incident)));
    });
    const hb = setInterval(() => reply.raw.write(heartbeat()), 15000);
    req.raw.on("close", () => {
      clearInterval(hb);
      unsubscribe();
      sseClients.delete(reply.raw);
    });
  });

  // ── reset / start fresh: wipe all incidents and re-baseline the sample
  // service, then push a clean snapshot to every connected client. ──
  app.post("/api/reset", async () => {
    store.clear();
    try { await customerDomain.reset(); } catch { /* service may be offline; still clear the board */ }
    const snap = encodeSse(snapshotMessage(store.list()));
    for (const client of sseClients) { try { client.write(snap); } catch { /* dropped connection */ } }
    return { ok: true };
  });

  // ── trigger a scenario (UI button, or an external incident webhook) ──
  app.post("/api/trigger", async (req, reply) => {
    const body = (req.body ?? {}) as { key?: string; scene?: number; subject?: string; source?: string; playbackDelayMs?: number };
    // Honest ingress label: default SIMULATOR; the Demo Lab sends DEMO.
    const source = body.source === "DEMO" ? "DEMO" : "SIMULATOR";
    if (Number.isFinite(body.playbackDelayMs)) {
      demoPlaybackDelayMs = Math.max(150, Math.min(3000, Math.round(body.playbackDelayMs!)));
    }
    const result = controller.trigger({ key: body.key, scene: body.scene, subject: body.subject, source, paced: true });
    if (!result.ok) {
      return reply.code(400).send({ error: result.reason });
    }
    return { incidentId: result.incidentId, scene: result.scenario.scene };
  });

  // ── approve / reject from the UI ──
  app.post("/api/incidents/:id/decision", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { decision?: string; actorId?: string };
    const decision = body.decision === "APPROVED" || body.decision === "REJECTED" ? body.decision : undefined;
    if (!decision) {
      return reply.code(400).send({ error: "decision must be APPROVED or REJECTED" });
    }
    const actorId = body.actorId?.trim() || "riley-lead";
    const settled = controller.decide(id, decision, actorId, "ui");
    // On a losing click, report who actually decided so the UI can say
    // "Decision already recorded by X via Slack" instead of a false failure.
    if (!settled) {
      const a = store.get(id)?.approval;
      return { settled, decidedBy: a?.decidedBy ?? null, decidedVia: a?.decidedVia ?? null, decision: a?.decision ?? null };
    }
    return { settled };
  });

  // ── Slack Events API: a message/mention opens an incident ──
  app.post("/slack/events", async (req: RawBodyRequest, reply) => {
    const body = (req.body ?? {}) as {
      type?: string;
      challenge?: string;
      event?: { type?: string; text?: string; bot_id?: string; channel?: string; ts?: string; thread_ts?: string };
    };

    if (body.type === "url_verification") {
      return { challenge: body.challenge };
    }

    if (!verifyOrReject(req, reply, config.slackSigningSecret)) {
      return reply;
    }

    lastSlackEventAt = now().toISOString();
    const event = body.event;
    // Ignore our own bot's messages to avoid trigger loops.
    if (event && !event.bot_id && (event.type === "app_mention" || event.type === "message")) {
      const key = scenarioKeyFromText(event.text ?? "");
      controller.trigger({
        key,
        subject: event.text,
        source: "SLACK",
        slackChannel: event.channel,
        slackThreadTs: event.thread_ts ?? event.ts,
      });
    }
    return { ok: true };
  });

  // ── Slack interactivity: Approve/Reject button callbacks ──
  app.post("/slack/interactions", async (req: RawBodyRequest, reply) => {
    if (!verifyOrReject(req, reply, config.slackSigningSecret)) {
      return reply;
    }
    const body = (req.body ?? {}) as { payload?: string };
    const parsed = parseInteractionPayload(body.payload ?? "");
    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.reason });
    }
    const principal = resolvePrincipal(parsed.interaction.slackUserId, userMap);
    controller.decide(parsed.interaction.incidentId, parsed.interaction.decision, principal, "slack");
    // 200 with empty body; the Presenter updates the card via chat.update.
    return reply.code(200).send();
  });

  return app;
}

/**
 * Verifies a Slack request signature when a signing secret is configured.
 * With no secret (local UI-only dev) the Slack routes are effectively
 * disabled: we refuse rather than trust an unverifiable request. Returns
 * true only when the caller may proceed.
 */
function verifyOrReject(req: RawBodyRequest, reply: FastifyReply, signingSecret: string | undefined): boolean {
  if (!signingSecret) {
    reply.code(401).send({ error: "slack not configured" });
    return false;
  }
  const result = verifySlackSignature({
    signingSecret,
    rawBody: req.rawBody ?? "",
    signatureHeader: req.headers["x-slack-signature"] as string | undefined,
    timestampHeader: req.headers["x-slack-request-timestamp"] as string | undefined,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!result.ok) {
    reply.code(401).send({ error: `slack signature: ${result.reason}` });
    return false;
  }
  return true;
}
