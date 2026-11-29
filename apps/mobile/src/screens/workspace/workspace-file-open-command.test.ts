import { describe, expect, it, vi } from "vitest";
import { openWorkspaceFileFromExplorer } from "@/screens/workspace/workspace-file-open-command";
import { FOCUSED_PANE_PLACEMENT } from "@/stores/workspace-layout-store";

function createInput(closeExplorerAfterOpen: boolean) {
  return {
    filePath: "src/app.tsx",
    persistenceKey: "server:workspace",
    closeExplorerAfterOpen,
    showMobileAgent: vi.fn(),
    openWorkspaceTabInFocusedPane: vi.fn(() => "file-tab"),
    focusWorkspaceTab: vi.fn(),
  };
}

describe("openWorkspaceFileFromExplorer", () => {
  it("closes the phone overlay after opening a file", () => {
    const input = createInput(true);

    openWorkspaceFileFromExplorer(input);

    expect(input.showMobileAgent).toHaveBeenCalledOnce();
  });

  it("keeps the tablet dock open after opening a file", () => {
    const input = createInput(false);

    openWorkspaceFileFromExplorer(input);

    expect(input.showMobileAgent).not.toHaveBeenCalled();
    expect(input.openWorkspaceTabInFocusedPane).toHaveBeenCalledOnce();
    expect(input.focusWorkspaceTab).toHaveBeenCalledWith("server:workspace", "file-tab");
  });

  it("opens the normalised path as a file tab in the focused pane", () => {
    const input = { ...createInput(false), filePath: "  src\\app.tsx " };

    openWorkspaceFileFromExplorer(input);

    expect(input.openWorkspaceTabInFocusedPane).toHaveBeenCalledWith(
      "server:workspace",
      { kind: "file", path: "src/app.tsx" },
      FOCUSED_PANE_PLACEMENT,
    );
  });

  it("still closes the overlay but opens nothing without a workspace", () => {
    const input = { ...createInput(true), persistenceKey: null };

    openWorkspaceFileFromExplorer(input);

    expect(input.showMobileAgent).toHaveBeenCalledOnce();
    expect(input.openWorkspaceTabInFocusedPane).not.toHaveBeenCalled();
  });

  it("opens nothing for a blank path", () => {
    const input = { ...createInput(false), filePath: "   " };

    openWorkspaceFileFromExplorer(input);

    expect(input.openWorkspaceTabInFocusedPane).not.toHaveBeenCalled();
    expect(input.focusWorkspaceTab).not.toHaveBeenCalled();
  });

  it("does not focus a tab the layout declined to open", () => {
    const input = { ...createInput(false), openWorkspaceTabInFocusedPane: vi.fn(() => null) };

    openWorkspaceFileFromExplorer(input);

    expect(input.focusWorkspaceTab).not.toHaveBeenCalled();
  });
});
