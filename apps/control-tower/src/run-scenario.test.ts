import { describe, it, expect } from "vitest";
import { DecisionRegistry } from "./decision-registry.js";
import { Presenter } from "./engine/presenter.js";
import { runScenario } from "./engine/run-scenario.js";
import { IncidentStore } from "./incident-store.js";
import { Controller } from "./controller.js";
import { SCENARIOS } from "./scenarios.js";
import { NoopSlackClient } from "./slack/slack-client.js";

const now = (): Date => new Date("2026-08-19T12:00:00.000Z");

async function play(scene: number) {
  const store = new IncidentStore();
  const decisions = new DecisionRegistry();
  let done: Promise<void> = Promise.resolve();
  const controller = new Controller({
    store, decisions, now, nextId: () => "INC-T",
    run: (ctx) => {
      const presenter = new Presenter({ incidentId: ctx.incidentId, store, slack: new NoopSlackClient(), now });
      done = runScenario({ scene: ctx.scenario.scene, incidentId: ctx.incidentId, store, decisions, presenter, now });
    },
  });
  controller.trigger({ scene });
  await done;
  return store.get("INC-T")!;
}

describe("guardrail scenes reach the real platform code", () => {
  it.each([
    [12, "ESCALATED"],
    [13, "BLOCKED"],
    [14, "BLOCKED"],
    [15, "HALTED"],
    [16, "ESCALATED"],
  ])("scene %i ends %s", async (scene, status) => {
    expect((await play(scene)).status).toBe(status);
  });

  it("labels every scripted scene as scripted in its own timeline", async () => {
    for (const s of SCENARIOS.filter((x) => x.scripted)) {
      const incident = await play(s.scene);
      expect(incident.timeline.some((t) => t.text.startsWith("Scripted illustration"))).toBe(true);
    }
  });
});
