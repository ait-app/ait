import { describe, expect, it } from "vitest";
import type { AgentMode } from "@ait/protocol/agent-types";
import { resolveNextAgentModeId } from "./mode";

const PLAN_MODE = { id: "plan", label: "Plan" } satisfies AgentMode;

const MODES = [
  PLAN_MODE,
  { id: "build", label: "Build" },
  { id: "full-access", label: "Full Access" },
] satisfies AgentMode[];

describe("resolveNextAgentModeId", () => {
  it("keeps other providers' cycle order even for a mode named yolo", () => {
    const modeOptions = [PLAN_MODE, { id: "yolo", label: "YOLO" }];
    expect(resolveNextAgentModeId({ provider: "other", modeOptions, selectedMode: "plan" })).toBe(
      "yolo",
    );
    expect(
      resolveNextAgentModeId({ provider: "ait-agent", modeOptions, selectedMode: "plan" }),
    ).toBeNull();
  });

  it("cycles from the selected mode to the next mode", () => {
    expect(
      resolveNextAgentModeId({ provider: "other", modeOptions: MODES, selectedMode: "build" }),
    ).toBe("full-access");
  });

  it("wraps from the last mode to the first mode", () => {
    expect(
      resolveNextAgentModeId({
        provider: "other",
        modeOptions: MODES,
        selectedMode: "full-access",
      }),
    ).toBe("plan");
  });

  it("treats an empty selection as the visible first mode", () => {
    expect(
      resolveNextAgentModeId({ provider: "other", modeOptions: MODES, selectedMode: "" }),
    ).toBe("build");
  });

  it("treats a stale selection as the visible first mode", () => {
    expect(
      resolveNextAgentModeId({
        provider: "other",
        modeOptions: MODES,
        selectedMode: "deleted-mode",
      }),
    ).toBe("build");
  });

  it("returns null when there are fewer than two modes", () => {
    expect(
      resolveNextAgentModeId({ provider: "other", modeOptions: [], selectedMode: "" }),
    ).toBeNull();
    expect(
      resolveNextAgentModeId({ provider: "other", modeOptions: [PLAN_MODE], selectedMode: "plan" }),
    ).toBeNull();
  });
});
