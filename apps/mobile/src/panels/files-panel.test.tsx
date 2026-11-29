/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface ExplorerProps {
  serverId: string;
  workspaceId: string;
  workspaceRoot: string;
  onOpenFile: (path: string) => void;
  onOpenFileToSide?: (path: string) => void;
  onAddToChat?: (path: string) => void;
}

const h = vi.hoisted(() => ({
  pane: null as unknown,
  root: "/repo" as string | null,
  canAddToChat: true,
  addFile: null as unknown as (path: string) => void,
  addFileInput: null as unknown,
  explorer: null as unknown,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/file-explorer-pane", () => ({
  FileExplorerPane: (props: unknown) => {
    h.explorer = props;
    return <div data-testid="file-explorer" />;
  },
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => h.pane }));
vi.mock("@/panels/use-add-file-to-chat", () => ({
  useAddFileToChat: (input: unknown) => {
    h.addFileInput = input;
    return { addFile: h.addFile, canAddToChat: h.canAddToChat };
  },
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => h.root }));

const { filesPanelRegistration } = await import("./files-panel");
const FilesPanel = filesPanelRegistration.component;

function paneContext(overrides: Record<string, unknown> = {}) {
  return {
    serverId: "host-a",
    workspaceId: "workspace-a",
    target: { kind: "files" },
    openPreferredTarget: vi.fn(),
    openTargetToSide: vi.fn(),
    ...overrides,
  };
}

function explorer(): ExplorerProps {
  return h.explorer as ExplorerProps;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.pane = paneContext();
  h.root = "/repo";
  h.canAddToChat = true;
  h.addFile = vi.fn();
  h.addFileInput = null;
  h.explorer = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FilesPanel", () => {
  it("is described by the files presentation", () => {
    expect(filesPanelRegistration.presentation?.label(((key: string) => key) as never)).toBe(
      "panels.files.label",
    );
  });

  it("says the workspace directory is missing instead of listing files", () => {
    h.root = null;
    const view = render(<FilesPanel />);

    expect(view.container.textContent).toBe("panels.file.directoryMissing");
    expect(screen.queryByTestId("file-explorer")).toBeNull();
  });

  it("rejects a tab that is not the files tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = paneContext({ target: { kind: "file", path: "a.ts" } });

    expect(() => render(<FilesPanel />)).toThrow(/requires files target/);
  });

  it("explores the workspace root and opens files where the user prefers them", () => {
    render(<FilesPanel />);
    const pane = h.pane as ReturnType<typeof paneContext>;

    expect(explorer()).toMatchObject({
      serverId: "host-a",
      workspaceId: "workspace-a",
      workspaceRoot: "/repo",
    });
    expect(h.addFileInput).toEqual({ serverId: "host-a", workspaceId: "workspace-a" });
    expect(explorer().onAddToChat).toBe(h.addFile);

    explorer().onOpenFile("src/main.ts");
    expect(pane.openPreferredTarget).toHaveBeenCalledWith(
      { kind: "file", path: "src/main.ts" },
      "explorerFiles",
    );

    explorer().onOpenFileToSide!("src/side.ts");
    expect(pane.openTargetToSide).toHaveBeenCalledWith({ kind: "file", path: "src/side.ts" });
  });

  it("offers neither open-to-side nor add-to-chat where they cannot work", () => {
    h.canAddToChat = false;
    h.pane = paneContext({ openTargetToSide: undefined });
    render(<FilesPanel />);

    expect(explorer().onOpenFileToSide).toBeUndefined();
    expect(explorer().onAddToChat).toBeUndefined();
  });
});
