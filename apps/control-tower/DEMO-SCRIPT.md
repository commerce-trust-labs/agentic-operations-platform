# Control Tower — demo talking track

A spoken voiceover script for the interactive Control Tower demo, mapped to
the narrative flow. Written to be *said*, not read — short clauses,
benefit-led. Two cuts: a full ~90-second walkthrough and a tight 45-second
version for a shorter slot.
For the click-by-click steps of the built-in **Guided demo** tour (pre-flight,
Slack approval, fallbacks), see [WALKTHROUGH.md](WALKTHROUGH.md).

Three delivery principles woven through both:
- **Narrate the "why," not the "what."** The audience can see the clicks;
  tell them what it *means*.
- **Lean on Slack.** Approving where incident comms already happen is the
  integration story.
- **Pre-empt "is this just localhost?"** Say it up front, once, then move on.

Pacing notes: at the approval gate, let the pause breathe — the *stop* is the
emotional beat. During resolution, keep the telemetry chart on screen so the
recovery lands visually.

---

## Full cut (~90 seconds)

**0:00–0:07 · Hook — the landing page**
> "This is our Operations Control Tower. The one idea behind it is
> *reusability* — the same governed building blocks handle every incident, so
> this isn't a one-off script, it's a platform. Quick note: we're running in
> our dev environment today, but the agent framework hooks straight into your
> cloud telemetry and CI/CD."

**0:08–0:34 · Guided walkthrough**
> "Let me take the guided tour. It spins up a real sample service, shows you
> the operating procedure that governs it, and walks the exact path an
> incident takes — so the structure is clear before things get noisy."

**0:35–0:48 · The trigger**
> "Now I'll trigger a P1 — a real database-latency failure. Watch the agent
> work in real time: it matches the procedure, assembles evidence, diagnoses
> the cascade, and freezes a plan. Every claim is grounded in evidence it can
> actually cite."

**0:49–0:53 · Human-in-the-loop gate** *(let the pause breathe)*
> "And here it *stops*. Notice it doesn't auto-execute a high-risk production
> change — it prepares the exact runbook and waits for explicit human
> sign-off. Separation of duties: the approver can't be the proposer."

**0:54–1:05 · Cross-platform proof — Slack**
> "That same approval is live in Slack, in the channel where incidents already
> happen. Your on-call doesn't need the dashboard — they can review the plan
> and approve right here. First valid decision wins, either side."

**1:06–1:28 · Resolution & verification** *(keep telemetry on screen)*
> "I approve — and the remediation runs against the real service. Watch the
> telemetry: p95 latency and wallet success recover to nominal. Verification
> passes, and the entire run is reconstructed from an append-only evidence
> ledger. Real service, governed investigation, human-gated action, verified
> recovery — fully auditable."

**Closer (optional)**
> "That's the loop: it does the operational work an on-call engineer would —
> but it's *governed*, and it refuses, provably, to do the wrong thing."

---

## Tight cut (~45 seconds)

**0:00–0:06 · Hook**
> "Our Operations Control Tower — one platform, reusable across every
> incident. Running in dev today; it plugs into your real telemetry and
> CI/CD."

**0:07–0:18 · Trigger + investigation**
> "I trigger a real P1 database-latency failure. The agent matches the
> procedure, diagnoses the cascade, and freezes a plan — every claim grounded
> in evidence."

**0:19–0:26 · Human gate** *(pause)*
> "Then it stops. No rogue production changes — it prepares the exact runbook
> and waits for human sign-off. The approver can't be the proposer."

**0:27–0:34 · Slack**
> "The approval is live in Slack, where incidents already happen — approve
> without ever opening the dashboard."

**0:35–0:45 · Resolution**
> "I approve, remediation runs, and the metrics recover to nominal —
> verified, and fully reconstructable from the evidence ledger. Governed
> automation that refuses to do the wrong thing."

---

## Quick reference — what's on screen per beat

| Beat | Screen | One-liner |
|---|---|---|
| Hook | Hero (REUSABILITY) | Platform, not a script |
| Walkthrough | Guided tour coach card | Structure before chaos |
| Trigger | Lifecycle stepper streaming | Real-time, evidence-grounded |
| Gate | Approval card + detailed plan | Human sign-off, separation of duties |
| Slack | #aop-tracker thread | Approve where you already work |
| Resolution | Telemetry recovers + timeline | Verified, auditable |

---

## Stakeholder Q&A — ready answers

**"Does this actually use AI, or is it a scripted map?"**
> Both, deliberately. The **governance steps are deterministic by design** — procedure matching, the policy engine, the approval gate, the frozen-plan and drift checks, execution, verification, and the evidence ledger are plain, repeatable code. Authority decisions must be provable, so they *must not* depend on a model. The only AI-shaped roles are the **Investigator and Planner**. In this demo those run through a deterministic, fixture-backed provider so the run is repeatable and can't flake on stage — but the output flows through the *real* agent logic (evidence-grounding, schema validation). The system is **provider-pluggable**: swap the simulated provider for a Claude (`@anthropic-ai/sdk`) adapter and only those two steps use the model in production. Honest one-liner: *"the governed pipeline is real; the agent's reasoning is stubbed for a repeatable demo and drops in Claude for a real deployment."*

**"Is this just localhost / a mockup?"**
> The pipeline is the real platform code — the same packages the 780-test suite covers. What's *simulated* is the target system: a real in-process customer-profile + wallet service we fault and remediate over HTTP, and a sandbox action connector (safe by design). Production swaps in real connectors to your cloud telemetry and CI/CD; nothing about the governance changes.

**"Could the AI make a rogue production change?"**
> No — that's the core guarantee. Any mutating action must clear the deterministic policy engine and, above low risk, a human approval gate. The approver can't be the proposer (separation of duties), what a human approved is cryptographically bound to the plan (drift forces re-approval), and there's a role-gated kill switch. Every refusal is pinned by a test that fails the build if it regresses.

**"How does it integrate with our tools?"**
> Triggers come from Slack/webhooks (later ServiceNow/PagerDuty); approvals happen in Slack *or* the dashboard, first valid decision wins; every step writes to an append-only evidence ledger the Control Tower reads from. Your on-call approves where incident comms already happen.

**"What's the confidence number?"**
> There isn't a single fabricated percentage — confidence is reported as **itemized, evidence-grounded dimensions** (coverage, hypothesis support, verification, source reliability). That honesty is the point.
