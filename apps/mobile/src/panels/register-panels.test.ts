import { describe, expect, it, vi } from "vitest";
import { getPanelRegistration, registerPanel } from "@/panels/panel-registry";

const mocks = vi.hoisted(() => ({
  stub: (kind: string) => ({ kind, component: () => null, useDescriptor: () => null }),
}));

vi.mock("@/panels/panel-registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/panels/panel-registry")>();
  return { ...actual, registerPanel: vi.fn(actual.registerPanel) };
});
vi.mock("@/panels/bot-panel", () => ({ botPanelRegistration: mocks.stub("bot") }));
vi.mock("@/panels/workspace-manager-panel", () => ({
  workspaceManagerPanelRegistration: mocks.stub("workspace_manager"),
}));
vi.mock("@/desktop/browser/panel", () => ({ browserPanelRegistration: mocks.stub("browser") }));
vi.mock("@/panels/agent-panel", () => ({ agentPanelRegistration: mocks.stub("agent") }));
vi.mock("@/panels/diff-panel", () => ({
  changesTreePanelRegistration: mocks.stub("changes_tree"),
  turnFileDiffPanelRegistration: mocks.stub("turn_file_diff"),
  commitDiffPanelRegistration: mocks.stub("commit_diff"),
  workingDiffPanelRegistration: mocks.stub("working_diff"),
}));
vi.mock("@/panels/draft-panel", () => ({ draftPanelRegistration: mocks.stub("draft") }));
vi.mock("@/panels/file-panel", () => ({ filePanelRegistration: mocks.stub("file") }));
vi.mock("@/panels/files-panel", () => ({ filesPanelRegistration: mocks.stub("files") }));
vi.mock("@/panels/new-tab-panel", () => ({ newTabPanelRegistration: mocks.stub("new_tab") }));
vi.mock("@/panels/notebook-panel", () => ({
  notebookPanelRegistration: mocks.stub("notebook"),
}));
vi.mock("@/panels/provider-subagent-panel", () => ({
  providerSubagentPanelRegistration: mocks.stub("provider_subagent"),
}));
vi.mock("@/panels/pull-request-panel", () => ({
  pullRequestPanelRegistration: mocks.stub("pull_request"),
}));
vi.mock("@/panels/schedule-panel", () => ({
  schedulePanelRegistration: mocks.stub("schedule"),
}));
vi.mock("@/panels/setup-panel", () => ({ setupPanelRegistration: mocks.stub("setup") }));
vi.mock("@/panels/terminal-panel", () => ({
  terminalPanelRegistration: mocks.stub("terminal"),
}));

const { ensurePanelsRegistered } = await import("./register-panels");

const BUILT_IN_KINDS = [
  "draft",
  "new_tab",
  "agent",
  "provider_subagent",
  "setup",
  "terminal",
  "browser",
  "file",
  "files",
  "pull_request",
  "schedule",
  "bot",
  "workspace_manager",
  "notebook",
  "commit_diff",
  "turn_file_diff",
  "working_diff",
  "changes_tree",
] as const;

describe("ensurePanelsRegistered", () => {
  it("registers every built-in panel under its own kind, once", () => {
    expect(getPanelRegistration("agent")).toBeUndefined();

    ensurePanelsRegistered();

    for (const kind of BUILT_IN_KINDS) {
      expect(getPanelRegistration(kind)?.kind).toBe(kind);
    }
    expect(registerPanel).toHaveBeenCalledTimes(BUILT_IN_KINDS.length);

    ensurePanelsRegistered();

    expect(registerPanel).toHaveBeenCalledTimes(BUILT_IN_KINDS.length);
  });
});
