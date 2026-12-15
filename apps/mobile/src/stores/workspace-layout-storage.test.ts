import { describe, expect, it } from "vitest";
import { WorkspaceLayoutPersistedStateSchema } from "./workspace-layout-storage";

describe("Workspace layout persistence", () => {
  it.each([
    { kind: "bot" },
    { kind: "bot", view: "settings" },
    { kind: "bot", view: "list" },
    { kind: "bot", view: "create" },
    { kind: "bot", botId: "bot-a" },
    { kind: "bot", botId: "bot-a", view: "settings" },
    { kind: "notebook" },
    { kind: "settings" },
    { kind: "settings", botFocusRequestId: 3 },
    { kind: "settings", view: "bot" },
  ])("restores %j alongside existing tabs", (target) => {
    const saved = {
      layoutByWorkspace: {
        "server:workspace": {
          focusedPaneId: "main",
          root: {
            kind: "pane",
            pane: {
              id: "main",
              tabIds: ["agent-tab", "bot-tab"],
              focusedTabId: "bot-tab",
              tabs: [
                { tabId: "agent-tab", target: { kind: "agent", agentId: "agent-a" }, createdAt: 1 },
                { tabId: "bot-tab", target, createdAt: 2 },
              ],
            },
          },
        },
      },
    };
    const restored = WorkspaceLayoutPersistedStateSchema.parse(JSON.parse(JSON.stringify(saved)));
    if (target.kind === "settings" && target.view === "bot") {
      expect(restored.layoutByWorkspace["server:workspace"].root).toMatchObject({
        pane: {
          tabs: [
            { target: { kind: "agent", agentId: "agent-a" } },
            { target: { kind: "settings", botFocusRequestId: 1 } },
          ],
        },
      });
    } else {
      expect(restored).toEqual(saved);
    }
  });
});
