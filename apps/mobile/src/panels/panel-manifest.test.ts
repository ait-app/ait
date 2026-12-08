import { describe, expect, it } from "vitest";
import {
  getPanelManifest,
  panelCanLaunchInPane,
  panelCompactSheetPolicy,
  panelResourceKey,
  panelSupportsHost,
} from "@/panels/panel-manifest";
import { panelTargetSupportsHost } from "@/panels/target-host";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

describe("panel manifest", () => {
  it("answers host support without React panel registration", () => {
    expect(panelSupportsHost("agent", "main")).toBe(true);
    expect(panelSupportsHost("agent", "explorer")).toBe(true);
    expect(panelSupportsHost("file", "explorer")).toBe(true);
    expect(panelSupportsHost("working_diff", "explorer")).toBe(true);
    expect(panelSupportsHost("new_tab", "explorer")).toBe(true);
    expect(panelSupportsHost("files", "explorer")).toBe(true);
    expect(panelSupportsHost("files", "main")).toBe(false);
    expect(panelSupportsHost("setup", "explorer")).toBe(false);
    expect(panelSupportsHost("workspace_manager", "main")).toBe(true);
    expect(panelSupportsHost("workspace_manager", "explorer")).toBe(false);
  });

  it("supports the sheet exactly for kinds with a compact sheet rule", () => {
    expect(panelSupportsHost("file", "sheet")).toBe(true);
    expect(panelSupportsHost("agent", "sheet")).toBe(true);
    expect(panelSupportsHost("provider_subagent", "sheet")).toBe(true);
    expect(panelSupportsHost("terminal", "sheet")).toBe(false);
    expect(panelSupportsHost("plugin", "sheet")).toBe(false);
  });

  it("lets navigation tabs hide their close button without losing their close action", () => {
    expect(getPanelManifest("files").showCloseButton).toBe(false);
    expect(getPanelManifest("changes_tree").showCloseButton).toBe(false);
    expect(getPanelManifest("agent").showCloseButton).toBe(true);
    expect(getPanelManifest("terminal").showCloseButton).toBe(true);
    expect(getPanelManifest("file").showCloseButton).toBe(true);
    expect(getPanelManifest("working_diff").showCloseButton).toBe(true);
  });

  it("hides a singleton launch only when it already exists in the destination pane", () => {
    expect(panelCanLaunchInPane("files", ["files"])).toBe(false);
    expect(panelCanLaunchInPane("changes_tree", ["changes_tree"])).toBe(false);
    expect(panelCanLaunchInPane("files", ["changes_tree"])).toBe(true);
    expect(panelCanLaunchInPane("files", [])).toBe(true);
    expect(panelCanLaunchInPane("terminal", ["terminal"])).toBe(true);
  });

  it("keeps durable resource identity separate from transient target input", () => {
    expect(
      panelResourceKey({ kind: "working_diff", focusPath: "src/a.ts", focusRequestId: 1 }),
    ).toBe(panelResourceKey({ kind: "working_diff", focusPath: "src/b.ts", focusRequestId: 2 }));
    expect(panelResourceKey({ kind: "file", path: "src/a.ts" })).not.toBe(
      panelResourceKey({ kind: "file", path: "src/b.ts" }),
    );
  });

  it.each([
    [{ kind: "new_tab" }, "new_tab:new_tab"],
    [{ kind: "draft", draftId: "draft-1" }, "draft:draft-1"],
    [{ kind: "agent", agentId: "agent-1" }, "agent:agent-1"],
    [
      { kind: "provider_subagent", parentAgentId: "agent-1", subagentId: "task-1" },
      "provider_subagent:agent-1:task-1",
    ],
    [{ kind: "terminal", terminalId: "terminal-1" }, "terminal:terminal-1"],
    [{ kind: "browser", browserId: "browser-1" }, "browser:browser-1"],
    [{ kind: "changes_tree" }, "changes_tree:changes_tree"],
    [{ kind: "files" }, "files:files"],
    [{ kind: "pull_request" }, "pull_request:pull_request"],
    [{ kind: "bot", view: "settings" }, "bot:bot"],
    [{ kind: "schedule", scheduleId: "schedule-1" }, "schedule:schedule"],
    [{ kind: "notebook" }, "notebook:notebook"],
    [{ kind: "setup", workspaceId: "workspace-1" }, "setup:workspace-1"],
    [{ kind: "commit_diff", sha: "abc123" }, "commit_diff:abc123"],
    [
      { kind: "plugin", pluginId: "p", panelId: "panel", context: "agent", agentId: "agent-1" },
      "plugin:p:panel:agent:agent-1",
    ],
    [
      { kind: "plugin", pluginId: "p", panelId: "panel", context: "workspace" },
      "plugin:p:panel:workspace",
    ],
  ])("gives %o the resource key %s", (target, key) => {
    expect(panelResourceKey(target as unknown as WorkspaceTabTarget)).toBe(key);
  });

  it("keeps one schedule and one bot tab whatever view they show", () => {
    expect(panelResourceKey({ kind: "schedule", view: "create" } as WorkspaceTabTarget)).toBe(
      panelResourceKey({ kind: "schedule", scheduleId: "schedule-2" } as WorkspaceTabTarget),
    );
    expect(panelCanLaunchInPane("schedule", ["schedule"])).toBe(false);
    expect(panelCanLaunchInPane("bot", ["bot"])).toBe(false);
    expect(panelCanLaunchInPane("notebook", ["notebook"])).toBe(false);
  });

  it("opens files and provider subagents in the compact sheet without an Open as tab", () => {
    const facts = { isWorkspaceRootAgent: () => false };

    expect(panelCompactSheetPolicy({ kind: "file", path: "src/a.ts" }, facts)).toEqual({
      openAsTab: false,
    });
    expect(
      panelCompactSheetPolicy(
        { kind: "provider_subagent", parentAgentId: "agent-1", subagentId: "task-1" },
        facts,
      ),
    ).toEqual({ openAsTab: false });
  });

  it("keeps terminals and other tab-only kinds out of the compact sheet", () => {
    const facts = { isWorkspaceRootAgent: () => false };

    expect(
      panelCompactSheetPolicy({ kind: "terminal", terminalId: "terminal-1" }, facts),
    ).toBeNull();
    expect(panelCompactSheetPolicy({ kind: "files" }, facts)).toBeNull();
  });

  it("keeps a workspace root agent in the tab strip and sheets any other agent", () => {
    const asked: string[] = [];
    const policyFor = (isRoot: boolean) =>
      panelCompactSheetPolicy(
        { kind: "agent", agentId: "agent-1" },
        {
          isWorkspaceRootAgent: (agentId) => {
            asked.push(agentId);
            return isRoot;
          },
        },
      );

    const root = policyFor(true);
    const child = policyFor(false);

    expect(asked).toEqual(["agent-1", "agent-1"]);
    expect(root).toBeNull();
    expect(child).toEqual({ openAsTab: true });
  });
});

describe("panelTargetSupportsHost", () => {
  it("answers for a built-in target from its kind's manifest", () => {
    expect(panelTargetSupportsHost({ kind: "files" }, "explorer")).toBe(true);
    expect(panelTargetSupportsHost({ kind: "files" }, "main")).toBe(false);
    expect(panelTargetSupportsHost({ kind: "file", path: "src/a.ts" }, "sheet")).toBe(true);
  });

  it("never places a plugin target in a pane host", () => {
    const plugin = {
      kind: "plugin",
      pluginId: "p",
      panelId: "panel",
      context: "workspace",
    } as unknown as WorkspaceTabTarget;

    expect(panelTargetSupportsHost(plugin, "main")).toBe(false);
    expect(panelTargetSupportsHost(plugin, "explorer")).toBe(false);
    expect(panelTargetSupportsHost(plugin, "sheet")).toBe(false);
  });
});
