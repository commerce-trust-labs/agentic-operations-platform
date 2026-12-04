# Control Tower — guided walkthrough run sheet

Click-by-click steps for presenting the live Control Tower with the built-in
**Guided demo** tour. For the spoken voiceover and the stakeholder Q&A, see
[DEMO-SCRIPT.md](DEMO-SCRIPT.md); this sheet tells you what to click, what
should appear, and what to do if it doesn't.

- **Live URL:** <https://aop-control-tower.onrender.com>
- **Sign-in:** **Continue with Google**, or enter your email for a one-time
  link. Your address must be on `AOP_ALLOWED_EMAILS` (the Render service's
  **Environment** tab, workspace `ctl`). Add your audience's addresses or
  domain there before the demo.
- **Length:** about 3–4 minutes for the tour, plus about 1 minute for the
  optional Slack beat.

---

## Pre-flight (T-10 minutes)

| # | Do | Expect |
|---|---|---|
| 1 | Open <https://aop-control-tower.onrender.com/healthz> | `{"ok":true,"slack":true}`. The first hit after idle can take ~50 s (free plan wakes up). |
| 2 | Open the site root and sign in | The landing page (REUSABILITY hero) loads. |
| 3 | **More ▾ → Reset demo**, then confirm the prompt | The incident rail is empty and the service is back to baseline. |
| 4 | Open Slack in a second window, in the channel the bot is in | The channel is visible next to the browser for the approval beat. |
| 5 | Optional smoke test: `@bot scene 2` in that channel, then **Reset demo** again | A thread opens, and an incident appears in the UI. This confirms Slack works end to end. |
| 6 | Close other tabs, zoom the browser to 110–125% | The text is readable on the projector. |

If `/healthz` shows `"slack":false`, the Slack env vars didn't load. Redeploy
the service from Render (**Manual Deploy → Deploy latest commit**) or skip the
Slack beat and approve in the UI.

---

## The walkthrough

Start it from the header: **More ▾ → Guided demo**. A coach card appears at
the bottom, the current target pulses orange, and the dots track progress
through 6 steps. **Exit tour** leaves at any point.

### Step 1/6 · Target service — "Spin up the sample service"
- **Click:** **Prime service →** (or **Prime & continue →**).
- **On screen:** the customer-domain chip is highlighted, and baseline metrics
  (profile p95 and wallet success) show in the card.
- **Say:** "Our target is a real customer-profile and wallet service, not a
  browser mock. Everything the pipeline does, it does to *this* service."

### Step 2/6 · Operating procedure — "Walk the wired SOP"
- **Click:** **Next →** after talking through the table.
- **On screen:** procedure ID and version, what it matches, required context,
  mandatory checks, the one allowed action, risk → approval route, and the
  budget ceiling.
- **Say:** "This is the operating procedure that governs the incident. It
  defines the evidence it must gather, the only action it may take, and the
  fact that a production change needs a human approver."

### Step 3/6 · Inject the fault — "Trigger the incident"
- **Click:** **Trigger P1 →**. The header's **Trigger Profile P1** button is
  highlighted; it does the same thing.
- **On screen:** "Injecting fault & matching procedure…", then a new P1 appears
  in the left rail and the tour moves on by itself.
- **Slack:** a new thread opens in the channel for this incident.
- **Say:** "I'm injecting a real fault: profile DB latency jumps to about 1.4
  seconds with the cache off, and that cascades into wallet authorization
  failures."

### Step 4/6 · Governed investigation — "Governed pipeline · …"
- **Click:** nothing. This step advances automatically when the run reaches the
  approval gate.
- **On screen:** the lifecycle stepper streams through matched → context →
  investigating → diagnosed → planned, and the inspector fills with the
  procedure, context freshness, evidence-grounded claims and the plan hash.
- **Say:** "Watch it work: it matches the procedure, assembles evidence,
  diagnoses the cascade and freezes a plan. Every claim cites evidence. It
  can't take any action yet."

### Step 5/6 · Human authorization — "Approve at the human gate" *(pause here)*
- **Stop and let the pause land.** This is the key beat.
- **On screen:** the highlighted approval card shows the R2 production action,
  the frozen plan and parameters, proposer `sam-oncall`, required role
  `senior_oncall`.
- **Say:** "And it stops. A production change is parked for a human. The
  approver can't be the proposer."
- **Approve one of two ways:**
  - **Slack (preferred):** switch to the Slack thread and click **Approve**.
    The card rewrites to the decision and the UI updates on its own.
    Say: "Same approval, live in Slack, where incidents already happen. First
    valid decision wins."
  - **UI:** click **Approve action →** in the coach card or the highlighted
    card.

### Step 6/6 · Verify & audit — "Verified — and fully reconstructable"
- **Click:** **Finish** when you're done talking.
- **On screen:** remediation runs, profile p95 drops back under 500 ms, wallet
  success recovers, verification passes, and the inspector shows the evidence
  ledger count.
- **Say:** "The approved fix ran against the real service, the probes passed,
  and the whole run is rebuilt from an append-only evidence ledger. Real
  service, governed investigation, human-gated action, verified recovery."

---

## Optional beats (after the tour)

| Beat | How | Point it makes |
|---|---|---|
| Trigger from Slack | In the channel: `@bot scene 8` (wallet idempotency) or `@bot retry storm` | Incidents open from chat. The UI picks it up live. |
| Demo Lab | **More ▾ → Demo Lab**, pick any of scenes 2–11 | The same governed building blocks run on ten different failure modes, and each stops before any production mutation. |
| Separation of duties | With `SLACK_USER_MAP` mapping a second person to `sam-oncall`, have them click **Approve** | The proposer's own approval is refused and escalated. |

---

## If something goes wrong

| Symptom | Fix on stage |
|---|---|
| Page spins for ~50 s | The free instance is waking up. Talk through the hook, then reload. Avoid this by doing pre-flight step 1. |
| Sent back to the sign-in page | The session ended (12 hours by default, or the server restarted without `AOP_AUTH_SECRET`). Sign in again. |
| "isn't on the access list" | Add the address or its `@domain` to `AOP_ALLOWED_EMAILS` on Render. It takes effect after the service restarts with the new value. |
| No Slack thread appears | Approve in the UI and keep going. Afterwards, check `/healthz` for `"slack":true` and the Slack app's Event Subscriptions URL. |
| Slack **Approve** errors | Approve in the UI. Afterwards, check the Interactivity URL: `https://aop-control-tower.onrender.com/slack/interactions`. |
| Tour stuck on step 4 | Wait about 10 s, since the run is paced. If it's still stuck, **Exit tour**, select the incident in the rail and approve from its card. |
| Old incidents clutter the rail | **More ▾ → Reset demo** and confirm. Incidents live in memory, so a restart or redeploy also clears them. |
