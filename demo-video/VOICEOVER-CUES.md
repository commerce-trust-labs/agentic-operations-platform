# Control Tower demo video — voiceover cue sheet

**Videos** (both 1:28, 1920×1080, H.264, silent):
- `control-tower-guided-demo-live.mp4`: the built-in Guided demo tour,
  recorded against the **live Render deploy**
  (https://aop-control-tower.onrender.com) with Slack connected. The
  right-hand Listener panel reads **SLACK INTERACTIVE APPROVALS ACTIVE**
  (#aop-tracker, Events API + interactive callbacks, signature valid).
- `control-tower-guided-demo-live-slack.mp4`: the same video with a Slack inset
  at **0:44–0:54**. The inset is your real screenshot of the #aop-tracker
  incident thread from the live deploy, cropped to the thread only (no
  sidebar, DMs or names). It comes from an earlier run (12:39), so its label
  says "the live deploy's incident thread" rather than "this run".

This run should also have posted its own INC-1001 thread to #aop-tracker at
about 13:15, with the card updating when the approval was made in the Control
Tower. It's worth checking there, and a screenshot of that thread would make a
same-run inset.

Timestamps are video time, read from the frames and accurate to about ±1 s. The lines are the
~90-second cut from `apps/control-tower/DEMO-SCRIPT.md`, fitted to the video.

| Video time | On screen | Say (your voiceover) |
|---|---|---|
| **0:00 – 0:13** | Landing page: REUSABILITY hero, rocket video | "This is our Operations Control Tower. The one idea behind it is *reusability*: the same governed building blocks handle every incident. It's a platform, not a one-off script." |
| **0:13 – 0:19** | Cursor clicks **Enter Control Tower**, the console opens, then **More ▾ → Guided demo** | "We're on the live deployment, wired to Slack. Let me take the guided tour." |
| **0:19 – 0:26** | Tour 1/6: sample service and its baseline metrics | "Our target is a real customer-profile and wallet service. Everything the pipeline does, it does to *this* service." |
| **0:26 – 0:38** | Tour 2/6: the operating procedure table | "This is the operating procedure that governs the incident. It defines the evidence the agent must gather, the one action it may take, and that a production change needs a human approver." |
| **0:38 – 0:43** | Tour 3/6, then cursor clicks **Trigger P1** at ~0:42 | "Now I'll trigger a real P1: database latency that cascades into wallet authorization failures." |
| **0:43 – 0:56** | Tour 4/6: lifecycle stepper streams, telemetry spikes to 1401 ms, evidence fills in. **In `-live-slack.mp4`, 0:44–0:54:** the Slack thread inset | "Watch the agent work in real time. It matches the procedure, assembles evidence, diagnoses the cascade and freezes a plan. Every claim is grounded in evidence it can cite, and every step streams into the incident channel in Slack." |
| **0:56 – 1:03** | Tour 5/6: approval card with the 4-step remediation plan *(let it breathe)* | "And here it *stops*. It won't auto-execute a high-risk production change. It waits for explicit human sign-off, and the approver can't be the proposer." |
| **1:03** | Cursor clicks **Approve action** | "Approve. The same approval is live in Slack, and the first valid decision wins." |
| **1:03 – 1:16** | Tour 6/6: remediation runs. By ~1:07 telemetry goes green: p95 1401 ms → 1 ms, wallet success 0% → 100% | "The approved fix runs against the real service, and the telemetry recovers. Verification passes." |
| **1:16 – 1:28** | Resolved incident: authorization card, evidence timeline, trust envelope (ledger: 10 events) | "And the entire run is reconstructed from an append-only evidence ledger. Governed investigation, human-gated action, verified recovery: fully auditable." |

## Recording your voiceover

- **QuickTime:** open the MP4 to rehearse against it. QuickTime can't record over
  a video track, so use iMovie or another editor for the final mix.
- **iMovie:** New Movie → import the MP4 → drag to the timeline → microphone
  button (Record Voiceover) → record while it plays → **Share → File**
  (1080p).
- **Pacing:** the gate at 0:56–1:03 is the emotional beat. Say less there, not
  more.

## Posting checklist

- Upload the **exported** file (with your voice), not the silent one.
- It shows only simulated data (`acme-corp`, sample customer IDs), with no real
  customers and no secrets. The public URL `aop-control-tower.onrender.com`
  appears nowhere on screen, and the site is password-protected anyway.
- Before posting publicly, decide whether it should come before or after the
  Home Depot conversation, since a public post is hard to take back.
