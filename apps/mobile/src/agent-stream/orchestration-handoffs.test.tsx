/** @vitest-environment jsdom */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@/i18n/i18next";
import { i18n } from "@/i18n/i18next";
import { createStreamPresentation } from "@/agent-stream/presentation";
import { Notification, OrchestrationHandoffGroupView } from "@/components/message";
import type { NotificationItem, StreamItem, ThoughtItem, ToolCallItem } from "@/types/stream";

function handoff(
  index: number,
  role: "planner" | "executor",
  modelLabel?: string,
  turnId = "turn-1",
): NotificationItem {
  return {
    kind: "notification",
    sourceType: "notification",
    id: `handoff-${index}`,
    turnId,
    timestamp: new Date(1_700_000_000_000 + index * 1000),
    level: "info",
    message: role === "executor" ? "Switched to execution" : "Returned to planning",
    metadata: {
      orchestrationExecutionId: `exec-${index}`,
      role,
      ...(modelLabel ? { model: { id: `raw-${index}`, label: modelLabel } } : {}),
    },
  };
}

function userMsg(id: string, text: string): StreamItem {
  return {
    kind: "user_message",
    id,
    turnId: "turn-1",
    timestamp: new Date(1_700_000_000_000),
    text,
  };
}

function assistantMsg(id: string, text: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    turnId: "turn-1",
    timestamp: new Date(1_700_000_050_000),
    text,
  };
}

function thought(id: string, text: string, turnId = "turn-1"): ThoughtItem {
  return {
    kind: "thought",
    id,
    turnId,
    timestamp: new Date(1_700_000_005_000),
    text,
    status: "ready",
  };
}

function exitPlanTool(id: string): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    turnId: "turn-1",
    timestamp: new Date(1_700_000_006_000),
    payload: {
      source: "agent",
      data: {
        provider: "antigravity",
        callId: id,
        name: "ExitPlanMode",
        status: "completed",
        error: null,
        detail: { type: "unknown", input: null, output: null },
      },
    },
  };
}

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("orchestration handoff projection and compact UI", () => {
  it("collapses 18 consecutive historical handoffs to a stable first hostId, breaks on assistant/tool/thought, and updates only the growing host revision", () => {
    const present = createStreamPresentation();

    const eighteen: NotificationItem[] = Array.from({ length: 18 }, (_, i) =>
      handoff(
        i + 1,
        i % 2 === 0 ? "executor" : "planner",
        i % 2 === 0 ? "Gemini 4 Hydrogen (Orchestrator)" : "Orchestrator (Neon)",
      ),
    );
    const tail: StreamItem[] = [
      userMsg("u1", "Fix the scheduler"),
      ...eighteen,
      assistantMsg("a1", "Applied the fix and verified tests."),
      handoff(19, "executor", "Gemini 4 Hydrogen (Orchestrator)"),
    ];
    const snapshot = [...tail];

    const first = present({
      tail,
      head: [],
      level: "overview",
      isTurnActive: false,
    });
    // Raw store array and item identities are untouched.
    expect(tail).toEqual(snapshot);
    // 18 consecutive handoffs collapse into 1 host row (handoff-1); no empty rows left behind.
    expect(first.tail.map((item) => item.id)).toEqual([
      "u1",
      "handoff-1",
      "a1:block:0",
      "handoff-19",
    ]);
    const group18 = first.handoffGroupsByHostId.get("handoff-1");
    expect(group18?.items).toHaveLength(18);
    expect(group18?.latest.id).toBe("handoff-18");
    // Isolated single handoff stays ungrouped.
    expect(first.handoffGroupsByHostId.get("handoff-19")).toBeUndefined();
    expect(first.historyGroupUpdatesByHostId.get("handoff-1")).toBe(group18);

    // Streaming unrelated head text with unchanged tail reuses cached tail and group reference.
    const liveTick = present({
      tail,
      head: [assistantMsg("a2", "Streaming...")],
      level: "overview",
      isTurnActive: true,
    });
    expect(liveTick.tail).toBe(first.tail);
    expect(liveTick.historyGroupUpdatesByHostId.get("handoff-1")).toBe(group18);

    // Growing the trailing handoff run creates a new revision ONLY for that host, keeping group18 stable.
    const tailWithGrowth: StreamItem[] = [...tail, handoff(20, "planner", "Orchestrator (Neon)")];
    const grown = present({
      tail: tailWithGrowth,
      head: [],
      level: "overview",
      isTurnActive: false,
    });
    expect(grown.tail.map((item) => item.id)).toEqual([
      "u1",
      "handoff-1",
      "a1:block:0",
      "handoff-19",
    ]);
    expect(grown.historyGroupUpdatesByHostId.get("handoff-1")).toBe(group18);
    const group2 = grown.handoffGroupsByHostId.get("handoff-19");
    expect(group2?.items.map((item) => item.id)).toEqual(["handoff-19", "handoff-20"]);
    expect(grown.historyGroupUpdatesByHostId.get("handoff-19")).toBe(group2);
  });

  it("breaks handoff runs on same-turn thoughts and hidden ExitPlanMode tools", () => {
    const present = createStreamPresentation();
    const tail: StreamItem[] = [
      userMsg("u1", "Plan and run"),
      thought("th-1", "Initial reasoning"),
      handoff(1, "executor"),
      // Later same-turn thought gets merged into th-1 by thinking-by-turn, but still broke raw run.
      thought("th-2", "More reasoning"),
      handoff(2, "planner"),
      // ExitPlanMode is hidden by tool projection, but still broke the raw run.
      exitPlanTool("exit-plan-1"),
      handoff(3, "executor"),
    ];

    const projected = present({
      tail,
      head: [],
      level: "overview",
      isTurnActive: false,
    });
    expect(projected.handoffGroupsByHostId.size).toBe(0);
    expect(projected.tail.map((item) => item.id)).toEqual([
      "u1",
      "thinking:turn:turn-1",
      "handoff-1",
      "handoff-2",
      "handoff-3",
    ]);
  });

  it("renders a collapsed 18-handoff group as one compact expandable row and toggles all 18 facts", async () => {
    await i18n.changeLanguage("zh-CN");
    const items = Array.from({ length: 18 }, (_, i) =>
      handoff(
        i + 1,
        i % 2 === 0 ? "executor" : "planner",
        i % 2 === 0 ? "Gemini 4 Hydrogen (Orchestrator)" : "Orchestrator (Neon)",
      ),
    );

    function Harness() {
      const [expanded, setExpanded] = useState(false);
      return (
        <>
          <OrchestrationHandoffGroupView
            groupId={items[0]!.id}
            items={items}
            expanded={expanded}
            onExpandedChange={(_, next) => setExpanded(next)}
          />
          <Notification
            level="info"
            message="fallback"
            metadata={{
              orchestrationExecutionId: "exec-99",
              role: "executor",
            }}
          />
        </>
      );
    }

    render(<Harness />);
    expect(screen.getByTestId("orchestration-handoff-group")).toBeTruthy();
    expect(screen.getByText("阶段切换（18 次）· 回到规划 · Orchestrator (Neon)")).toBeTruthy();
    expect(screen.queryByTestId("orchestration-handoff-group-items")).toBeNull();
    // Single isolated handoff renders compact left-aligned row (not old full-width divider).
    expect(screen.getByTestId("orchestration-handoff-row")).toBeTruthy();
    expect(screen.getByText("转入执行")).toBeTruthy();
    expect(screen.queryByTestId("orchestration-phase-divider")).toBeNull();

    // Expand reveals all 18 original handoffs.
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("orchestration-handoff-group-items")).toBeTruthy();
    expect(screen.getAllByTestId(/^orchestration-handoff-item-/)).toHaveLength(18);

    // Collapse returns cleanly to 1 compact row.
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByTestId("orchestration-handoff-group-items")).toBeNull();
  });
});
