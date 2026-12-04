import { describe, it, expect } from "vitest";
import {
  BASIC_AUTH_CHALLENGE,
  DEFAULT_DEMO_USER,
  credentialsFromEnv,
  isAuthorized,
  isUngatedPath,
} from "./basic-auth.js";

const EXPECTED = { user: "demo", password: "s3cret:with-colon" };

function header(user: string, password: string, scheme = "Basic"): string {
  return `${scheme} ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
}

describe("credentialsFromEnv", () => {
  it("leaves the gate off when no password is configured", () => {
    expect(credentialsFromEnv({})).toBeUndefined();
    expect(credentialsFromEnv({ AOP_DEMO_PASSWORD: "" })).toBeUndefined();
    expect(credentialsFromEnv({ AOP_DEMO_PASSWORD: "   " })).toBeUndefined();
  });

  it("defaults the user name when only a password is set", () => {
    expect(credentialsFromEnv({ AOP_DEMO_PASSWORD: "pw" })).toEqual({ user: DEFAULT_DEMO_USER, password: "pw" });
    expect(credentialsFromEnv({ AOP_DEMO_PASSWORD: "pw", AOP_DEMO_USER: "  " })).toEqual({ user: DEFAULT_DEMO_USER, password: "pw" });
  });

  it("uses a configured user name, trimmed, and keeps the password exactly as set", () => {
    expect(credentialsFromEnv({ AOP_DEMO_PASSWORD: " pw ", AOP_DEMO_USER: " riley " })).toEqual({ user: "riley", password: " pw " });
  });
});

describe("isAuthorized", () => {
  it("CRITICAL: accepts the configured credentials, including a password that contains a colon", () => {
    expect(isAuthorized(header("demo", "s3cret:with-colon"), EXPECTED)).toBe(true);
  });

  it("accepts the scheme case-insensitively and tolerates surrounding whitespace", () => {
    expect(isAuthorized(`  ${header("demo", "s3cret:with-colon", "basic")}  `, EXPECTED)).toBe(true);
  });

  it("CRITICAL: rejects a missing header", () => {
    expect(isAuthorized(undefined, EXPECTED)).toBe(false);
    expect(isAuthorized("", EXPECTED)).toBe(false);
  });

  it("CRITICAL: rejects a wrong password or a wrong user", () => {
    expect(isAuthorized(header("demo", "nope"), EXPECTED)).toBe(false);
    expect(isAuthorized(header("riley", "s3cret:with-colon"), EXPECTED)).toBe(false);
    expect(isAuthorized(header("demo", "s3cret"), EXPECTED)).toBe(false);
  });

  it("rejects other schemes and malformed values", () => {
    expect(isAuthorized(header("demo", "s3cret:with-colon", "Bearer"), EXPECTED)).toBe(false);
    expect(isAuthorized("Basic", EXPECTED)).toBe(false);
    expect(isAuthorized("Basic not*base64!", EXPECTED)).toBe(false);
    expect(isAuthorized(`Basic ${Buffer.from("no-separator").toString("base64")}`, EXPECTED)).toBe(false);
  });
});

describe("isUngatedPath", () => {
  it("keeps the health probe and the signature-verified Slack callbacks open", () => {
    expect(isUngatedPath("/healthz")).toBe(true);
    expect(isUngatedPath("/slack/events")).toBe(true);
    expect(isUngatedPath("/slack/interactions?retry=1")).toBe(true);
  });

  it("CRITICAL: gates the UI, the API, the event stream, and assets", () => {
    for (const url of ["/", "/api/stream", "/api/trigger", "/api/incidents/INC-1/decision", "/assets/videos/mission/x.mp4", "/healthz/extra", "/slack"]) {
      expect(isUngatedPath(url)).toBe(false);
    }
  });
});

describe("BASIC_AUTH_CHALLENGE", () => {
  it("asks the browser for Basic credentials", () => {
    expect(BASIC_AUTH_CHALLENGE.startsWith("Basic realm=")).toBe(true);
  });
});
