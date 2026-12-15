import { describe, expect, it, test } from "vitest";
import {
  buildDeterministicWorkspaceTabId,
  normalizeWorkspaceTabTarget,
  workspaceTabTargetsEqual,
} from "./identity";
import { getPanelManifest, panelResourceKey } from "@/panels/panel-manifest";

describe("New tab identity", () => {
  it("stays outside deterministic target identity", () => {
    const target = { kind: "new_tab" } as const;

    expect(normalizeWorkspaceTabTarget(target)).toEqual(target);
    expect(workspaceTabTargetsEqual(target, target)).toBe(false);
    expect(() => buildDeterministicWorkspaceTabId(target)).toThrow(
      "New tabs do not have deterministic target identities",
    );
  });
});

describe("provider subagent tab identity", () => {
  test("normalizes and compares the parent and provider child as one tab identity", () => {
    const target = normalizeWorkspaceTabTarget({
      kind: "provider_subagent",
      parentAgentId: " parent-a ",
      subagentId: " child-a ",
    });

    expect(target).toEqual({
      kind: "provider_subagent",
      parentAgentId: "parent-a",
      subagentId: "child-a",
    });
    expect(
      target &&
        workspaceTabTargetsEqual(target, {
          kind: "provider_subagent",
          parentAgentId: "parent-a",
          subagentId: "child-a",
        }),
    ).toBe(true);
  });

  test("does not collide when parent and child ids contain separators", () => {
    const first = buildDeterministicWorkspaceTabId({
      kind: "provider_subagent",
      parentAgentId: "a_b",
      subagentId: "c",
    });
    const second = buildDeterministicWorkspaceTabId({
      kind: "provider_subagent",
      parentAgentId: "a",
      subagentId: "b_c",
    });

    expect(first).not.toBe(second);
  });
});

describe("working diff tab identity", () => {
  const target = {
    kind: "working_diff" as const,
    focusPath: "src/example.ts",
    focusRequestId: 1,
  };

  it("normalizes file focus navigation", () => {
    expect(
      normalizeWorkspaceTabTarget({
        ...target,
        focusPath: " src\\example.ts ",
      }),
    ).toEqual(target);
  });

  it("treats focus as navigation state rather than tab identity", () => {
    expect(workspaceTabTargetsEqual(target, target)).toBe(true);
    expect(workspaceTabTargetsEqual(target, { ...target, focusPath: "src/other.ts" })).toBe(false);
    expect(workspaceTabTargetsEqual(target, { ...target, focusRequestId: 2 })).toBe(false);
    const workingDiffId = buildDeterministicWorkspaceTabId(target);
    const otherFocusId = buildDeterministicWorkspaceTabId({
      ...target,
      focusPath: "src/other.ts",
    });
    const fileId = buildDeterministicWorkspaceTabId({
      kind: "file",
      path: target.focusPath,
    });

    expect(workingDiffId).toBe("working_diff");
    expect(workingDiffId).toBe(otherFocusId);
    expect(workingDiffId).not.toBe(fileId);
  });
});

describe("workspace utility panel identity", () => {
  it.each(["files", "pull_request"] as const)(
    "normalizes and deterministically keys %s",
    (kind) => {
      const target = { kind };

      expect(normalizeWorkspaceTabTarget(target)).toEqual(target);
      expect(buildDeterministicWorkspaceTabId(target)).toBe(kind);
      expect(workspaceTabTargetsEqual(target, target)).toBe(true);
    },
  );
});

describe("workspace notebook identity", () => {
  it("normalizes to one experimental singleton tab", () => {
    const target = { kind: "notebook" } as const;

    expect(normalizeWorkspaceTabTarget(target)).toEqual(target);
    expect(buildDeterministicWorkspaceTabId(target)).toBe("notebook");
    expect(workspaceTabTargetsEqual(target, target)).toBe(true);
    expect(getPanelManifest("notebook").singleton).toBe(true);
    expect(panelResourceKey(target)).toBe("notebook:notebook");
  });
});

describe("turn file diff identity", () => {
  it("reuses the agent's file tab but updates its target for another turn", () => {
    const first = {
      kind: "turn_file_diff",
      path: "/tmp/file",
      agentId: "agent",
      anchorCallId: "w1",
    } as const;
    const second = { ...first, anchorCallId: "w2" };
    expect(normalizeWorkspaceTabTarget(first)).toEqual(first);
    expect(normalizeWorkspaceTabTarget({ ...first, anchorCallId: "" })).toBeNull();
    expect(workspaceTabTargetsEqual(first, second)).toBe(false);
    expect(buildDeterministicWorkspaceTabId(first)).toBe(buildDeterministicWorkspaceTabId(second));
    expect(panelResourceKey(first)).toBe(panelResourceKey(second));
    expect(panelResourceKey({ ...first, agentId: "other" })).not.toBe(panelResourceKey(first));
  });
});

describe("commit diff tab identity", () => {
  it("keys a commit diff tab by its sha", () => {
    expect(buildDeterministicWorkspaceTabId({ kind: "commit_diff", sha: "abc123" })).toBe(
      "commit_diff_abc123",
    );
  });

  it("does not collide a commit diff tab id with a file tab id", () => {
    const diffId = buildDeterministicWorkspaceTabId({ kind: "commit_diff", sha: "abc123" });
    const fileId = buildDeterministicWorkspaceTabId({
      kind: "file",
      path: "abc123",
    });
    expect(diffId).not.toBe(fileId);
  });

  it("treats two commit diff targets with the same sha as equal", () => {
    expect(
      workspaceTabTargetsEqual(
        { kind: "commit_diff", sha: "abc123" },
        { kind: "commit_diff", sha: "abc123" },
      ),
    ).toBe(true);
  });

  it("treats commit diff targets with different shas as unequal", () => {
    expect(
      workspaceTabTargetsEqual(
        { kind: "commit_diff", sha: "abc123" },
        { kind: "commit_diff", sha: "def456" },
      ),
    ).toBe(false);
  });

  it("normalizes a commit diff target", () => {
    expect(
      normalizeWorkspaceTabTarget({
        kind: "commit_diff",
        sha: "abc123",
      }),
    ).toEqual({ kind: "commit_diff", sha: "abc123" });
  });

  it("rejects a commit diff target with a blank sha", () => {
    expect(
      normalizeWorkspaceTabTarget({
        kind: "commit_diff",
        sha: "   ",
      }),
    ).toBeNull();
  });
});

describe("plugin panel tab identity", () => {
  it("discards persisted plugin targets after plugin removal", () => {
    expect(
      normalizeWorkspaceTabTarget({
        kind: "plugin",
        pluginId: "review",
        panelId: "details",
        context: "workspace",
      }),
    ).toBeNull();
  });

  it("gives workspace and agent instances distinct stable ids", () => {
    const workspace = buildDeterministicWorkspaceTabId({
      kind: "plugin",
      pluginId: "review",
      panelId: "details",
      context: "workspace",
    });
    const agent = buildDeterministicWorkspaceTabId({
      kind: "plugin",
      pluginId: "review",
      panelId: "details",
      context: "agent",
      agentId: "agent-1",
    });

    expect(workspace).toBe("plugin_workspace_6_review_7_details");
    expect(agent).toBe("plugin_agent_6_review_7_details_7_agent-1");
  });
});

it("normalizes and separates schedule list, creation and edit navigation", () => {
  expect(
    normalizeWorkspaceTabTarget({ kind: "schedule", scheduleId: " task-1 ", view: "list" }),
  ).toEqual({ kind: "schedule", scheduleId: "task-1" });
  expect(normalizeWorkspaceTabTarget({ kind: "schedule", scheduleId: " " })).toEqual({
    kind: "schedule",
    view: "list",
  });
  const targets = [
    { kind: "schedule" as const },
    { kind: "schedule" as const, view: "create" as const },
    { kind: "schedule" as const, scheduleId: "task-1" },
  ];
  expect(new Set(targets.map(buildDeterministicWorkspaceTabId))).toEqual(new Set(["schedule"]));
  expect(new Set(targets.map(panelResourceKey)).size).toBe(1);
  expect(getPanelManifest("schedule").singleton).toBe(true);
  expect(workspaceTabTargetsEqual(targets[0], { kind: "schedule", view: "list" })).toBe(true);
  expect(
    workspaceTabTargetsEqual(targets[2], { kind: "schedule", scheduleId: "task-1", view: "edit" }),
  ).toBe(false);
  expect(normalizeWorkspaceTabTarget({ kind: "schedule", filter: "paused" })).toEqual({
    kind: "schedule",
    view: "list",
    filter: "paused",
  });
  expect(
    workspaceTabTargetsEqual(targets[0], { kind: "schedule", view: "list", filter: "paused" }),
  ).toBe(false);
});

describe("Bot tab identity", () => {
  it("legacy_bot_targets_normalize_to_singleton", () => {
    expect(
      normalizeWorkspaceTabTarget({ kind: "bot", botId: "b1", view: "list" } as never),
    ).toEqual({ kind: "bot" });
    expect(normalizeWorkspaceTabTarget({ kind: "bot", view: "create" } as never)).toEqual({
      kind: "bot",
    });
    expect(normalizeWorkspaceTabTarget({ kind: "bot", botId: "b1" } as never)).toEqual({
      kind: "bot",
    });
    expect(
      normalizeWorkspaceTabTarget({ kind: "bot", botId: "b1", view: "settings" } as never),
    ).toEqual({ kind: "settings", botFocusRequestId: 1 });
    expect(getPanelManifest("bot").singleton).toBe(true);
    expect(workspaceTabTargetsEqual({ kind: "bot" }, { kind: "bot" })).toBe(true);
  });

  it("treats repeated Bot scroll requests as updates to one settings tab", () => {
    const botSettings = { kind: "settings", botFocusRequestId: 1 } as const;
    const general = { kind: "settings" } as const;
    expect(normalizeWorkspaceTabTarget(botSettings)).toEqual(botSettings);
    expect(getPanelManifest("settings").singleton).toBe(true);
    expect(panelResourceKey(general)).toBe(panelResourceKey(botSettings));
    expect(buildDeterministicWorkspaceTabId({ kind: "bot" })).toBe("bot");
    expect(buildDeterministicWorkspaceTabId(botSettings)).toBe("settings");
    expect(buildDeterministicWorkspaceTabId(general)).toBe("settings");
    expect(workspaceTabTargetsEqual(general, botSettings)).toBe(false);
    expect(workspaceTabTargetsEqual(botSettings, { kind: "settings", botFocusRequestId: 2 })).toBe(
      false,
    );
  });
});

describe("draft tab identity", () => {
  const setup = {
    provider: "codex",
    cwd: "/repo",
    modeId: "plan",
    model: "gpt-5",
    thinkingOptionId: "high",
    featureValues: { fast: true },
  };

  it("trims the launch setup and fills optional fields", () => {
    expect(
      normalizeWorkspaceTabTarget({
        kind: "draft",
        draftId: " d1 ",
        setup: {
          provider: " codex ",
          cwd: " /repo ",
          modeId: "  ",
          model: " gpt-5 ",
          thinkingOptionId: null,
          featureValues: { fast: true },
        },
      }),
    ).toEqual({
      kind: "draft",
      draftId: "d1",
      setup: {
        provider: "codex",
        cwd: "/repo",
        modeId: null,
        model: "gpt-5",
        thinkingOptionId: null,
        featureValues: { fast: true },
      },
    });
  });

  it.each([
    ["a non-object", "codex"],
    ["a missing provider", { cwd: "/repo" }],
    ["a blank working directory", { provider: "codex", cwd: "  " }],
  ])("drops a setup that is %s", (_label, invalid) => {
    expect(
      normalizeWorkspaceTabTarget({ kind: "draft", draftId: "d1", setup: invalid } as never),
    ).toEqual({ kind: "draft", draftId: "d1" });
  });

  it("defaults malformed feature values to none and rejects a blank draft id", () => {
    const target = normalizeWorkspaceTabTarget({
      kind: "draft",
      draftId: "d1",
      setup: { provider: "codex", cwd: "/repo", featureValues: "fast" },
    } as never);
    expect(target).toMatchObject({ setup: { featureValues: {}, modeId: null, model: null } });
    expect(normalizeWorkspaceTabTarget({ kind: "draft", draftId: "  " })).toBeNull();
  });

  it("compares drafts by id and by every part of their setup", () => {
    const draft = (patch?: Partial<typeof setup> | null) =>
      ({
        kind: "draft",
        draftId: "d1",
        ...(patch === null ? {} : { setup: { ...setup, ...patch } }),
      }) as const;

    expect(workspaceTabTargetsEqual(draft(), draft())).toBe(true);
    expect(workspaceTabTargetsEqual(draft(null), draft(null))).toBe(true);
    expect(workspaceTabTargetsEqual(draft(), draft(null))).toBe(false);
    expect(workspaceTabTargetsEqual(draft(), { ...draft(), draftId: "d2" })).toBe(false);
    expect(workspaceTabTargetsEqual(draft(), draft({ model: "gpt-4" }))).toBe(false);
    expect(workspaceTabTargetsEqual(draft(), draft({ featureValues: { fast: false } }))).toBe(
      false,
    );
    expect(
      workspaceTabTargetsEqual(
        draft(),
        draft({ featureValues: { fast: true, web: true } as never }),
      ),
    ).toBe(false);
    expect(
      workspaceTabTargetsEqual(draft(), draft({ featureValues: { slow: true } as never })),
    ).toBe(false);
  });
});
