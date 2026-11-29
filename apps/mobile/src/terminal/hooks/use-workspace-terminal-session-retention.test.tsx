/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TerminalState } from "@ait/protocol/messages";
import { getWorkspaceTerminalSession } from "@/terminal/runtime/workspace-terminal-session";
import { useWorkspaceTerminalSessionRetention } from "./use-workspace-terminal-session-retention";

const STATE = { rows: 1, cols: 1, grid: [], scrollback: [], cursor: { row: 0, col: 0 } };

function remember(scopeKey: string): void {
  getWorkspaceTerminalSession({ scopeKey }).snapshots.set({
    terminalId: "terminal-1",
    state: STATE as unknown as TerminalState,
  });
}

function remembered(scopeKey: string): boolean {
  return (
    getWorkspaceTerminalSession({ scopeKey }).snapshots.get({ terminalId: "terminal-1" }) !== null
  );
}

function retain(scopeKey: string | null) {
  return renderHook(
    (props: { scopeKey: string | null }) => useWorkspaceTerminalSessionRetention(props),
    {
      initialProps: { scopeKey },
    },
  );
}

describe("useWorkspaceTerminalSessionRetention", () => {
  afterEach(() => {
    cleanup();
  });

  it("keeps a workspace's terminal snapshots until its last consumer unmounts", () => {
    const first = retain("workspace-a");
    const second = retain("workspace-a");
    remember("workspace-a");

    first.unmount();
    expect(remembered("workspace-a")).toBe(true);

    second.unmount();
    expect(remembered("workspace-a")).toBe(false);
  });

  it("releases the previous workspace when the consumer moves to another one", () => {
    const consumer = retain("workspace-a");
    remember("workspace-a");

    consumer.rerender({ scopeKey: "workspace-b" });
    remember("workspace-b");

    expect(remembered("workspace-a")).toBe(false);
    expect(remembered("workspace-b")).toBe(true);

    consumer.rerender({ scopeKey: null });
    expect(remembered("workspace-b")).toBe(false);
  });

  it("does not hold a session open while there is no workspace", () => {
    const consumer = retain(null);
    const other = retain("workspace-c");
    remember("workspace-c");

    // Unmounting the scope-less consumer must not release someone else's session.
    consumer.unmount();
    expect(remembered("workspace-c")).toBe(true);

    other.unmount();
    expect(remembered("workspace-c")).toBe(false);
  });
});
