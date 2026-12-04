# Control Tower — interactive demo

A production-styled **operations console** for the Agentic Operations
Platform. The screen is an *incident workspace surrounded by a visible trust
envelope*: the left rail lists incidents, the center shows the selected
incident's lifecycle and the current decision, and the right inspector proves
*why each action was allowed* — procedure + version, context freshness,
evidence-grounded claims, the frozen-plan hash, the policy result, the
`ON_BEHALF_OF` authorization, the connector (SANDBOX vs real), and the ledger
event count. A **live approval gate can be acted on from the UI or a real
Slack thread** (first valid decision wins), and a **Demo Lab** drawer houses
ten customer profile / wallet lab incidents. It runs the **same real platform
code** the CLI demo (`pnpm demo`) and the test suite exercise — the UI just
streams it. The five guardrail scenes (ambiguous ticket, frozen plan, preflight
drift, emergency halt, budget) live in the CLI demo (`pnpm demo`).

Design language: dark enterprise console —
Inter + JetBrains Mono, orange for *authorization required*, blue for
*evidence/context*, green only for *verified*, red only for *blocked/failed*.
Confidence is shown as **itemized, evidence-grounded dimensions — never a
single fabricated percentage**, because that honesty is the product's whole
point.

```
┌──────────── trigger ────────────┐        ┌──────── act from anywhere ───────┐
 UI button  ─┐                              UI "Approve"  ─┐
 Slack msg  ─┤─► governed pipeline ──park──► Slack button ─┤─► first one wins
 webhook    ─┘        (real @aop)     at gate               └─► other = no-op
                          │
                          ▼   Server-Sent Events
                   live board + Slack thread, always in sync
```

## Run it (UI only — no Slack, no database)

From the repo root:

```bash
pnpm install
pnpm ui              # starts on http://localhost:4000
```

Open <http://localhost:4000>. Click **▶ Trigger incident** to run the governed
happy path — it parks at the approval gate; click **Approve (as riley-lead)**
and watch it execute, verify, and resolve. The **Demo Lab** scenes 2–11 walk
through customer profile / wallet incidents (cache stampede, hot key, stale
KYC, retry storm, …), each stopping before any production mutation.

The Slack pill in the header reads **UI-only** until you wire Slack below.

## Turn on real Slack (approve from a Slack thread)

Slack integration is entirely optional and reads its credentials from the
environment — **nothing secret is ever committed.** You need to do three
things Claude can't do for you: create a Slack app, and expose this server
with a public URL.

### 1. Create a Slack app

- Go to <https://api.slack.com/apps> → **Create New App** → *From scratch*.
- **OAuth & Permissions** → Bot Token Scopes: add `chat:write`,
  `app_mentions:read`, `channels:history` (and `groups:history` for private
  channels). Install to your workspace and copy the **Bot User OAuth Token**
  (`xoxb-…`).
- **Basic Information** → copy the **Signing Secret**.
- Invite the bot to a channel (`/invite @yourbot`) and copy that channel's ID
  (right-click the channel → *Copy link*; the `C0…` at the end is the id).

### 2. Expose this server publicly

Slack must reach your machine. In a second terminal:

```bash
ngrok http 4000            # or: cloudflared tunnel --url http://localhost:4000
```

Copy the public `https://…` URL it prints.

- **Interactivity & Shortcuts** → turn on → Request URL:
  `https://…/slack/interactions`
- **Event Subscriptions** → turn on → Request URL: `https://…/slack/events`
  (Slack sends a one-time challenge — the server answers it automatically).
  Under *Subscribe to bot events* add `app_mention` (and `message.channels`
  if you want any message in the channel to open an incident). Reinstall the
  app if prompted.

### 3. Start the server with the credentials

Put your secrets in a git-ignored `.env.local` at the repo root (never
committed — `.gitignore` already excludes `.env.*`):

```bash
cp .env.example .env.local        # then edit .env.local with your real values
./run-demo.sh ui                  # sources .env.local automatically
```

`.env.local` holds:

```bash
export SLACK_BOT_TOKEN=xoxb-…
export SLACK_SIGNING_SECRET=…
export SLACK_CHANNEL=C0…          # channel to post UI-triggered incidents into
# optional: bind Slack users to demo principals (approver must differ from the
# proposer sam-oncall; unmapped users act as riley-lead by default)
export SLACK_USER_MAP="U0YOURID:riley-lead"
```

Or export them by hand and run `pnpm ui` — same effect. `./run-demo.sh ui`
additionally opens an ngrok tunnel (if installed) and prints the two Slack
Request URLs to paste back into the app.

Now the loop is closed:

- **@-mention the bot** in the channel (e.g. "@bot checkout is throwing 500s")
  → an incident opens, threads its progress, and posts an **Approve / Reject**
  card when it reaches the gate. Add "scene 3" etc. to fire a Demo Lab incident.
- Click **Approve** in Slack *or* in the UI — whichever acts first wins, the
  Slack card rewrites to the decision, and the UI updates over SSE. Try it
  both ways.

> Real Slack's button callback can only be exercised end-to-end on a machine
> with your Slack app + a public tunnel — it can't be tested from inside a
> sandbox. The UI-only path needs none of that and is fully deterministic.

## Host it on Render (one shareable URL)

The repo root has a `render.yaml` blueprint. In Render: **New → Blueprint**,
pick this repository, and apply. It deploys `main` to the free plan.

- **Sign-in.** People sign in with Google or with a one-time link emailed to
  them, and only addresses on the allowlist get in. On Render sign-in is always
  on and fails closed: until `AOP_ALLOWED_EMAILS` is set, nobody can get in.
  Locally, with none of the settings below, the server is open. `/healthz` and
  the two Slack callbacks stay open, because Slack's request signature
  protects those. See [Sign-in, rate limits and activity](#sign-in-rate-limits-and-activity).
- **Slack (optional).** Set `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`,
  `SLACK_CHANNEL` and `SLACK_USER_MAP` in the dashboard, then set
  `SLACK_CALLBACK_URL` to the service URL
  (`https://<name>.onrender.com`). Point the Slack app's two Request URLs at
  `/slack/interactions` and `/slack/events` on that URL — no ngrok needed.
- **Free plan sleeps** after about 15 minutes idle, and the next visit waits
  about a minute while it wakes. Open the URL a few minutes before a demo, or
  switch the plan to *Starter* for the day.
- **One instance only.** Incidents live in memory: a redeploy or a wake from
  sleep starts with an empty board, and scaling out would split the state.

## Sign-in, rate limits and activity

Set these on the Render service's **Environment** tab (`render.yaml` lists
them):

| Variable | What it does |
|---|---|
| `AOP_ALLOWED_EMAILS` | Who may sign in: exact addresses and whole domains, separated by commas or spaces, e.g. `you@gmail.com @homedepot.com`. A domain entry matches that domain only, not its subdomains. Removing someone locks them out on their next request. |
| `AOP_ADMIN_EMAILS` | Who may open **More ▾ → Activity log** (`/admin/activity`). Defaults to the exact addresses in the allowlist, never whole domains. |
| `AOP_AUTH_SECRET` | Signs session cookies and sign-in links. Render generates it. If it's unset, a random one is made at boot and everyone is signed out on restart. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Turn on **Continue with Google**. |
| `RESEND_API_KEY`, `AOP_EMAIL_FROM` | Turn on **Email me a sign-in link**. |
| `AOP_SESSION_HOURS` | Session length. Default 12. |
| `AOP_ACTIVITY_SLACK_CHANNEL` | Optional. Posts each sign-in, and each refused one, to this Slack channel. Needs the Slack bot token. |

**Google.** In Google Cloud Console → APIs & Services: configure the OAuth
consent screen (External, scopes `openid` and `email`), then **Credentials →
Create credentials → OAuth client ID → Web application**. Add the authorized
redirect URI `https://<service>.onrender.com/auth/google/callback`, and
`http://localhost:4000/auth/google/callback` if you want it locally. While the
consent screen is in *Testing*, only the test users you list there can sign in
with Google. Publish it to let anyone on the allowlist in.

**Email links.** Create a [Resend](https://resend.com) API key. Until you verify
a sending domain in Resend, its shared `onboarding@resend.dev` sender only
delivers to your own Resend account address. Verify a domain and set
`AOP_EMAIL_FROM` (e.g. `Control Tower <demo@yourdomain.com>`) to email anyone
else on the allowlist. A link works once and expires in 15 minutes. Opening it
shows a **Continue** button, so a mail scanner that opens the link can't use it
up. The answer to "email me a link" is the same whether or not the address is
on the allowlist, so the form can't be used to probe the list.

**Rate limits** (in memory, per instance):

| What | Limit |
|---|---|
| Google sign-in and link confirmation | 30 per IP per 5 minutes |
| "Email me a link" | 10 per IP and 3 per address per 15 minutes, 60 sent per hour in total |
| API calls | 600 per user per minute |
| Trigger, reset, onboard | 30 per user per 5 minutes |

Over the limit, forms show a "too many attempts" page and the API returns `429`
with `Retry-After`. Each refusal is recorded.

**Activity.** The server records sign-ins (Google or email), refused sign-ins,
links sent, sign-outs, each screen opened in the UI (landing, console, an
incident, guided-demo step N, Demo Lab, Applications, onboarding, inspector),
and every state-changing API call (trigger, approve or reject, reset, onboard),
each with the person's email and IP. Admins see it at **More ▾ → Activity log**
(JSON at `/api/admin/activity`). That view lives in memory and empties on a
restart or a free-plan sleep. Every event is also written to the server log as
JSON, so Render → **Logs**, searching `activity`, is the durable record.

## What's real, what's simulated

- **Real:** the governed pipeline (OPC match → context → investigation → frozen
  plan → policy → approval gate → preflight → execute → verify → evidence
  ledger), every guardrail, the separation-of-duties check (the proposer
  cannot approve their own action — try approving *as sam-oncall* in the UI and
  it escalates), the Slack signature verification.
- **Simulated by design:** the action connector (a sandbox), the LLM provider
  (a fixed transcript so the demo is deterministic), and the identity
  directory. Real production connectors are the explicitly-scoped next phase.

## How it's built

| Concern | File |
| --- | --- |
| Incident state + change fan-out (SSE source) | `src/incident-store.ts` |
| Approve-from-anywhere (race-safe, first wins) | `src/decision-registry.ts` |
| Scenario catalogue | `src/scenarios.ts` |
| SSE wire format | `src/sse.ts` |
| Orchestration seam (id alloc, decision routing) | `src/controller.ts` |
| Slack signature verify / blocks / interaction parse / principal map | `src/slack/*` |
| The event-emitting pipeline (all six scenes) | `src/engine/run-scenario.ts` |
| HTTP + SSE + Slack wiring | `src/server.ts` |
| The single-page UI | `public/index.html` |

Everything except the transport (`server.ts`), the presentation engine
(`engine/**`, which drives the real `@aop` packages live, like `apps/demo`),
and the Slack network client is unit-tested to 100% in `pnpm test`.
