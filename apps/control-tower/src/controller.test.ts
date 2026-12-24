import { describe, it, expect, vi } from "vitest";
import { Controller, defaultService, defaultSeverity, defaultSubject, type TriggerContext } from "./controller.js";
import { DecisionRegistry } from "./decision-registry.js";
import { IncidentStore } from "./incident-store.js";

const NOW = new Date("2026-08-19T12:00:00.000Z");

function make(nextId?: () => string) {
  const store = new IncidentStore();
  const decisions = new DecisionRegistry();
  const run = vi.fn<(ctx: TriggerContext) => void>();
  const controller = new Controller({ store, decisions, run, now: () => NOW, nextId });
  return { store, decisions, run, controller };
}

describe("Controller", () => {
  it("triggers the happy path by default, creating an incident and invoking the runner", () => {
    const { store, run, controller } = make(() => "INC-1");
    const result = controller.trigger({});
    expect(result).toEqual({ ok: true, incidentId: "INC-1", scenario: expect.objectContaining({ scene: 1 }) });
    expect(store.get("INC-1")?.subject).toBe("Customer profile DB latency cascading into wallet authorization failures");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ incidentId: "INC-1", scenario: expect.objectContaining({ scene: 1 }) }));
  });

  it("triggers a scenario by key", () => {
    const { run, controller } = make(() => "INC-2");
    const r = controller.trigger({ key: "pool-exhaustion" });
    expect(r.ok).toBe(true);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ scenario: expect.objectContaining({ scene: 6 }) }));
  });

  it("passes interactive pacing through to the runner", () => {
    const { run, controller } = make(() => "INC-P");
    controller.trigger({ key: "happy-path", paced: true });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ paced: true }));
  });

  it("stamps meta on create: P1 for the happy path, honest source, service, gate", () => {
    const { store, controller } = make(() => "INC-M");
    controller.trigger({ key: "happy-path", source: "SIMULATOR" });
    expect(store.get("INC-M")).toMatchObject({ severity: "P1", service: "customer-profile-service", source: "SIMULATOR", mode: "Auto investigation", humanGate: "Required for R2+ actions" });
  });

  it("defaults source to SIMULATOR and severity to P2 for guardrail scenes", () => {
    const { store, controller } = make(() => "INC-G");
    controller.trigger({ key: "pool-exhaustion" });
    expect(store.get("INC-G")).toMatchObject({ severity: "P2", source: "SIMULATOR" });
  });

  it("honors an explicit source (e.g. SLACK, DEMO)", () => {
    const { store, controller } = make(() => "INC-S");
    controller.trigger({ key: "happy-path", source: "SLACK" });
    expect(store.get("INC-S")!.source).toBe("SLACK");
  });

  it("triggers a scenario by scene number", () => {
    const { controller } = make(() => "INC-3");
    const r = controller.trigger({ scene: 3 });
    expect(r.ok && r.scenario.key).toBe("hot-key");
  });

  it("passes a custom subject through, trimming it, and Slack thread context", () => {
    const { store, run, controller } = make(() => "INC-4");
    controller.trigger({ subject: "  DB latency  ", slackChannel: "C1", slackThreadTs: "9.9" });
    expect(store.get("INC-4")?.subject).toBe("DB latency");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ slackChannel: "C1", slackThreadTs: "9.9", subject: "DB latency" }));
  });

  it("uses the per-scene default subject when a blank one is given", () => {
    const { store, controller } = make(() => "INC-5");
    controller.trigger({ scene: 2, subject: "   " });
    expect(store.get("INC-5")?.subject).toBe("Profile cache stampede after synchronized TTL expiry");
  });

  it("rejects an unknown scenario without creating an incident or running", () => {
    const { store, run, controller } = make();
    const r = controller.trigger({ key: "does-not-exist" });
    expect(r).toEqual({ ok: false, reason: "unknown_scenario" });
    expect(store.list()).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });

  it("uses the built-in sequential id generator when none is injected", () => {
    const { controller } = make();
    const a = controller.trigger({});
    const b = controller.trigger({});
    expect(a.ok && a.incidentId).toBe("INC-1001");
    expect(b.ok && b.incidentId).toBe("INC-1002");
  });

  it("routes a decision to the registry (true once, false on the late second)", async () => {
    const { decisions, controller } = make(() => "INC-6");
    const p = decisions.await("INC-6");
    expect(controller.decide("INC-6", "APPROVED", "riley-lead", "slack")).toBe(true);
    expect(controller.decide("INC-6", "REJECTED", "sam", "ui")).toBe(false);
    await expect(p).resolves.toMatchObject({ decision: "APPROVED", via: "slack" });
  });
});

describe("defaultSubject", () => {
  it("has a distinct line for every scene and a fallback", () => {
    const subjects = Array.from({ length: 16 }, (_, index) => defaultSubject(index + 1));
    expect(new Set(subjects).size).toBe(16);
    expect(defaultSubject(99)).toBe("Incident");
  });
});

describe("defaultSeverity", () => {
  it("is P1 for the happy path and P2 otherwise", () => {
    expect(defaultSeverity(1)).toBe("P1");
    expect(defaultSeverity(4)).toBe("P2");
  });
});

describe("defaultService", () => {
  it("routes profile and wallet demo scenes to their customer-domain services", () => {
    expect(defaultService(2)).toBe("customer-profile-service");
    expect(defaultService(5)).toBe("customer-profile-service");
    expect(defaultService(3)).toBe("customer-profile-service");
    expect(defaultService(4)).toBe("wallet-service");
    expect(defaultService(6)).toBe("customer-profile-service");
  });
});
