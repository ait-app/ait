import { describe, expect, it } from "vitest";
import { resolveAccountPro } from "./use-account-pro";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-22T00:00:00Z");

function endingIn(ms: number) {
  return resolveAccountPro(new Date(NOW + ms).toISOString(), NOW);
}

describe("resolveAccountPro", () => {
  it("has Pro until the expiry, and changes when it passes", () => {
    const endsAt = NOW + 95 * DAY;
    expect(endingIn(95 * DAY)).toEqual({ pro: "pro", changesAt: endsAt });
    expect(endingIn(1000)).toEqual({ pro: "pro", changesAt: NOW + 1000 });

    const expiresAt = new Date(endsAt).toISOString();
    expect(resolveAccountPro(expiresAt, endsAt - 1).pro).toBe("pro");
    expect(resolveAccountPro(expiresAt, endsAt).pro).toBe("none");
  });

  it("has no Pro once the expiry has passed", () => {
    expect(endingIn(0)).toEqual({ pro: "none", changesAt: null });
    expect(endingIn(-DAY)).toEqual({ pro: "none", changesAt: null });
  });

  it("keeps Pro with no end date apart from an expiry that is unknown", () => {
    expect(resolveAccountPro(null, NOW)).toEqual({ pro: "pro", changesAt: null });
    expect(resolveAccountPro(undefined, NOW)).toEqual({ pro: "unknown", changesAt: null });
    expect(resolveAccountPro("not a date", NOW)).toEqual({ pro: "unknown", changesAt: null });
  });
});
