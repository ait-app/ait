/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStatusDot } from "@/components/agent-status-dot";

afterEach(cleanup);

type DotProps = Parameters<typeof AgentStatusDot>[0];

function dotColour(props: DotProps): string | null {
  const { container } = render(<AgentStatusDot {...props} />);
  const dot = container.firstElementChild;
  return dot instanceof HTMLElement ? dot.style.backgroundColor : null;
}

describe("agent status dot", () => {
  it.each<[string, DotProps, string]>([
    ["a working agent", { status: "running", requiresAttention: false }, "rgb(38, 138, 224)"],
    [
      "an agent waiting on a permission",
      { status: "running", requiresAttention: true, pendingPermissionCount: 1 },
      "rgb(179, 120, 36)",
    ],
    ["a failed agent", { status: "error", requiresAttention: false }, "rgb(241, 46, 47)"],
    [
      "a finished agent nobody has looked at",
      { status: "idle", requiresAttention: true, attentionReason: "finished" },
      "rgb(41, 159, 81)",
    ],
  ])("colours %s", (_name, props, colour) => {
    expect(dotColour(props)).toBe(colour);
  });

  it("draws nothing for a settled agent unless inactive dots are requested", () => {
    expect(dotColour({ status: "idle", requiresAttention: false })).toBeNull();
    expect(dotColour({ status: "idle", requiresAttention: null, showInactive: true })).toBe(
      "rgb(228, 228, 231)",
    );
  });

  it.each([null, undefined, "", "paused"])("draws nothing for the status %j", (status) => {
    expect(dotColour({ status, requiresAttention: true, showInactive: true })).toBeNull();
  });
});
