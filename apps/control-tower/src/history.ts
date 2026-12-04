/**
 * Seeded historical tickets for the Control Tower home page.
 *
 * The IncidentStore is an ephemeral per-session read-model that starts empty,
 * so on a fresh load the board had nothing to show. These already-terminal
 * incidents give the left pane a realistic backlog of past work the moment
 * the operator enters — resolved remediations, a halted merge held for human
 * review, and an ambiguous ticket that escalated. They are illustrative demo
 * history, not live pipeline output; live runs (Trigger Profile P1, Demo Lab)
 * append on top of them.
 */
import type { Incident, IncidentStore, TimelineEntry, TimelineKind } from "./incident-store.js";

interface SeedSpec {
  id: string;
  minutesAgo: number;
  durationMin: number;
  severity: Incident["severity"];
  service: string;
  subject: string;
  status: Incident["status"];
  lane: Incident["lane"];
  trust?: Incident["trust"];
  events: [TimelineKind, string, string?][];
}

const SPECS: SeedSpec[] = [
  {
    id: "INC-4402", minutesAgo: 128, durationMin: 9, severity: "P2", service: "customer-profile-service",
    subject: "Wallet authorization latency after cache node eviction",
    status: "RESOLVED", lane: "RESOLVED",
    trust: { procedure: "opc_profile_db_latency_cascade", procedureVersion: "v1.0.0", contextFresh: "4/4", claims: "5/5", planIntegrity: "SHA-256 verified", policy: "REQUIRE_APPROVAL", authorization: "ON_BEHALF_OF", connector: "SANDBOX", ledger: 10 },
    events: [
      ["step", "Cache node evicted; profile p95 rose to 820 ms against a 500 ms wallet timeout"],
      ["ok", "Diagnosis: cache-aside disabled after eviction — 5/5 claims evidence-grounded", "HYPOTHESIS"],
      ["approval", "Approved by riley-lead (via Slack) — executes under ON_BEHALF_OF identity", "APPROVAL"],
      ["ok", "Verification: VERIFIED; 12/12 wallet authorization probes passed", "VERIFICATION"],
    ],
  },
  {
    id: "INC-4398", minutesAgo: 372, durationMin: 6, severity: "P1", service: "wallet-service",
    subject: "Duplicate debit refused by idempotency ledger",
    status: "RESOLVED", lane: "RESOLVED",
    trust: { procedure: "opc_wallet_idempotency", procedureVersion: "v1.0.0", contextFresh: "3/3", claims: "4/4", planIntegrity: "SHA-256 verified", policy: "AUTO_APPROVE", connector: "SANDBOX", ledger: 8 },
    events: [
      ["step", "Client retried a lost $249.00 debit after the idempotency record's TTL"],
      ["ok", "Ledger-bound idempotency replayed the original result instead of re-charging", "ACTION_RESULT"],
      ["ok", "Verification: VERIFIED — no duplicate debit reached the ledger", "VERIFICATION"],
    ],
  },
  {
    id: "INC-4391", minutesAgo: 1490, durationMin: 3, severity: "P1", service: "identity-service",
    subject: "Customer profile merge halted for ownership review",
    status: "HALTED", lane: "INVESTIGATING",
    trust: { procedure: "opc_profile_reconciliation", procedureVersion: "v1.0.0", contextFresh: "2/3", policy: "REQUIRE_APPROVAL", connector: "SANDBOX", ledger: 5 },
    events: [
      ["step", "Merge would relink wallet wal_3019 across two customer profiles"],
      ["blocked", "riley-lead halted the run → ESCALATED_HUMAN_OVERRIDE", "OUTCOME"],
      ["why", "authoritative ownership was ambiguous; funds held frozen pending human review"],
    ],
  },
  {
    id: "INC-4385", minutesAgo: 1655, durationMin: 5, severity: "P3", service: "customer-profile-service",
    subject: "Profile read-replica lag flagged; action deferred",
    status: "RESOLVED", lane: "RESOLVED",
    trust: { procedure: "opc_replica_lag", procedureVersion: "v1.0.0", contextFresh: "3/3", claims: "3/3", planIntegrity: "SHA-256 verified", policy: "AUTO_APPROVE", connector: "SANDBOX", ledger: 7 },
    events: [
      ["step", "Replica revision trailed primary by 3 writes; displayed balance briefly stale"],
      ["ok", "Read-your-writes routing waited for revision parity — no stale spend", "ACTION_RESULT"],
      ["ok", "Verification: VERIFIED once replica caught up", "VERIFICATION"],
    ],
  },
  {
    id: "INC-4377", minutesAgo: 2880, durationMin: 2, severity: "P2", service: "request-router",
    subject: "Ambiguous ticket escalated to human triage",
    status: "ESCALATED", lane: "OPC_MATCHED",
    trust: { policy: "REQUIRE_APPROVAL", connector: "SANDBOX", ledger: 3 },
    events: [
      ["step", "Ticket scored almost equally against profile and wallet reconciliation procedures"],
      ["blocked", "Outcome: AMBIGUOUS_ESCALATE — no OPC auto-selected", "CONTEXT"],
      ["why", "below the confidence margin it escalates rather than guessing the wrong remediation"],
    ],
  },
];

function buildTimeline(events: SeedSpec["events"], startMs: number, spanMin: number): TimelineEntry[] {
  const step = events.length > 1 ? (spanMin * 60000) / (events.length - 1) : 0;
  return events.map(([kind, text, evidenceType], i) => ({
    seq: i + 1,
    at: new Date(startMs + Math.round(step * i)).toISOString(),
    kind,
    text,
    evidenceType,
  }));
}

/** Seed the store with illustrative past tickets, dated relative to `now`. */
export function seedHistory(store: IncidentStore, now: Date): void {
  for (const s of SPECS) {
    const createdMs = now.getTime() - s.minutesAgo * 60000;
    const updatedMs = createdMs + s.durationMin * 60000;
    store.seed({
      id: s.id,
      scene: 0,
      sceneTitle: "History",
      subject: s.subject,
      lane: s.lane,
      status: s.status,
      severity: s.severity,
      service: s.service,
      source: "SIMULATOR",
      mode: "Auto investigation",
      humanGate: "Required for R2+ actions",
      trust: s.trust,
      timeline: buildTimeline(s.events, createdMs, s.durationMin),
      createdAt: new Date(createdMs).toISOString(),
      updatedAt: new Date(updatedMs).toISOString(),
    });
  }
}
