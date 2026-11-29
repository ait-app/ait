// @vitest-environment jsdom
import React, { type CSSProperties, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { treeRowPaddingLeft } from "@/components/tree-primitives";
import type { WorkingDiffMode } from "@/git/diff-document";
import type { ParsedDiffFile } from "@/git/use-diff-query";
import { ChangedFilesTree } from "./changed-files-tree";
import { JumpToFile } from "./jump-to-file";

const harness = vi.hoisted(() => ({
  triggers: new Map<string, { onLongPress?: () => void }>(),
}));

vi.mock("@/attachments/use-workspace-file-drag-source", () => ({
  useWorkspaceFileDragSource: () => undefined,
}));
vi.mock("@/components/file-change-icon", () => ({ FileChangeIcon: () => null }));
vi.mock("@/components/material-file-icon", () => ({ MaterialFileIcon: () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
}));
vi.mock("@/components/ui/scroll-view", async () => {
  const native = await import("react-native");
  return { FlatList: native.FlatList, ScrollView: native.ScrollView };
});
vi.mock("@/components/ui/context-menu", async () => {
  const { StyleSheet } = await import("react-native");
  return {
    ContextMenu: ({ children }: { children: ReactNode }) => children,
    ContextMenuTrigger: (props: {
      children: ReactNode;
      testID?: string;
      style: (state: { pressed: boolean; hovered?: boolean }) => unknown;
      accessibilityState?: { expanded?: boolean };
      "aria-selected"?: boolean;
      onPress?: () => void;
      onLongPress?: () => void;
      onContextMenu?: () => void;
      onHoverIn?: () => void;
      onHoverOut?: () => void;
    }) => {
      if (props.testID) harness.triggers.set(props.testID, props);
      return (
        <div
          data-testid={props.testID}
          aria-expanded={props.accessibilityState?.expanded}
          aria-selected={props["aria-selected"]}
          style={StyleSheet.flatten(props.style({ pressed: false }) as never) as CSSProperties}
          onClick={props.onPress}
          onContextMenu={props.onContextMenu}
          onMouseEnter={props.onHoverIn}
          onMouseLeave={props.onHoverOut}
        >
          {props.children}
        </div>
      );
    },
  };
});
vi.mock("@/components/file-actions-menu", () => ({
  FileActionsContextMenuContent: (props: Record<string, unknown>) => (
    <div
      data-testid={`${String(props.testIDPrefix)}-menu`}
      data-file-kind={String(props.fileKind)}
      data-reveal-target={String(props.revealTargetName)}
    >
      {Object.entries(props)
        .filter(([name, value]) => name.startsWith("on") && typeof value === "function")
        .map(([name, value]) => (
          <button key={name} data-action={name} onClick={value as () => void} />
        ))}
    </div>
  ),
}));
vi.mock("@/components/ui/floating-action-button", () => ({
  FLOATING_ACTION_BUTTON_CLEARANCE: 72,
  FloatingActionButton: ({
    accessibilityLabel,
    onPress,
    testID,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
    testID: string;
  }) => <button data-testid={testID} aria-label={accessibilityLabel} onClick={onPress} />,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  SHEET_HEADER_CLOSE_PADDING_SCALE: 1,
  SHEET_HORIZONTAL_PADDING_SCALE: 4,
  AdaptiveModalSheet: ({
    children,
    header,
    visible,
    onClose,
    testID,
  }: {
    children: ReactNode;
    header: { title: string };
    visible: boolean;
    onClose: () => void;
    testID: string;
  }) =>
    visible ? (
      <div data-testid={testID}>
        <h2>{header.title}</h2>
        <button data-testid="sheet-close" onClick={onClose} />
        {children}
      </div>
    ) : null,
}));

function diffFile(path: string, additions: number, deletions: number): ParsedDiffFile {
  return { path, isNew: false, isDeleted: false, additions, deletions, hunks: [] };
}

// Folders sort before files: packages/app/src/{components/button.tsx, index.ts}, docs/guide.md,
// README.md. The single-child chain packages/app/src is shown as one row.
const files = [
  diffFile("README.md", 1, 1),
  diffFile("packages/app/src/index.ts", 2, 0),
  diffFile("packages/app/src/components/button.tsx", 10, 3),
  diffFile("docs/guide.md", 4, 0),
];

function rowOrder(): string[] {
  return [
    ...screen.getByTestId("changes-file-tree").querySelectorAll("[data-testid$='-name']"),
  ].map((node) => node.textContent ?? "");
}

function folder(dirPath: string) {
  return screen.getByTestId(`diff-folder-${dirPath}-toggle`);
}

function fileRowNamed(name: string) {
  const label = screen.getByText(name);
  const row = label.closest("[data-testid$='-toggle']");
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return row;
}

function folderAction(dirPath: string, action: string) {
  const button = screen
    .getByTestId(`diff-folder-${dirPath}-menu`)
    .querySelector(`[data-action='${action}']`);
  return button instanceof HTMLElement ? button : null;
}

function renderTree(
  props: Partial<React.ComponentProps<typeof ChangedFilesTree>> = {},
  mode: WorkingDiffMode = { kind: "working" },
) {
  const onSelectFile = vi.fn();
  const onCollapsedFolderPathsChange = vi.fn();
  const view = render(
    <ChangedFilesTree
      files={files}
      mode={mode}
      onSelectFile={onSelectFile}
      collapsedFolderPaths={[]}
      onCollapsedFolderPathsChange={onCollapsedFolderPathsChange}
      {...props}
    />,
  );
  return { ...view, onSelectFile, onCollapsedFolderPathsChange };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.triggers.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ChangedFilesTree", () => {
  it("lists folders before files, compressing single-child folder chains", () => {
    renderTree();

    expect(rowOrder()).toEqual([
      "docs",
      "guide.md",
      "packages/app/src",
      "components",
      "button.tsx",
      "index.ts",
      "README.md",
    ]);
  });

  it("totals each folder's changes and indents rows by depth", () => {
    renderTree();

    expect(screen.getByTestId("diff-folder-packages/app/src-stat").textContent).toBe("+12-3");
    expect(screen.getByTestId("diff-folder-packages/app/src/components-stat").textContent).toBe(
      "+10-3",
    );
    const nested = screen.getByTestId("diff-folder-packages/app/src/components-name")
      .parentElement as HTMLElement;
    expect(nested.style.paddingLeft).toBe(`${treeRowPaddingLeft(1)}px`);
    expect(fileRowNamed("button.tsx").style.paddingLeft).toBe(`${treeRowPaddingLeft(2)}px`);
  });

  it("hides the contents of a collapsed folder", () => {
    renderTree({ collapsedFolderPaths: ["packages/app/src"] });

    expect(rowOrder()).toEqual(["docs", "guide.md", "packages/app/src", "README.md"]);
    expect(folder("packages/app/src").getAttribute("aria-expanded")).toBe("false");
    expect(folder("docs").getAttribute("aria-expanded")).toBe("true");
  });

  it("collapses a folder on press and expands it on the next", () => {
    const { onCollapsedFolderPathsChange, rerender } = renderTree();

    fireEvent.click(folder("docs"));
    expect(onCollapsedFolderPathsChange).toHaveBeenLastCalledWith(["docs"]);
    expect(folder("docs").getAttribute("aria-selected")).toBe("true");

    rerender(
      <ChangedFilesTree
        files={files}
        mode={{ kind: "working" }}
        onSelectFile={vi.fn()}
        collapsedFolderPaths={["docs", "packages/app/src"]}
        onCollapsedFolderPathsChange={onCollapsedFolderPathsChange}
      />,
    );
    fireEvent.click(folder("docs"));
    expect(onCollapsedFolderPathsChange).toHaveBeenLastCalledWith(["packages/app/src"]);
  });

  it("leaves a folder alone when the press ends a text selection", () => {
    const { onCollapsedFolderPathsChange } = renderTree();
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      toString: () => "docs",
    } as Selection);

    fireEvent.click(folder("docs"));

    expect(onCollapsedFolderPathsChange).not.toHaveBeenCalled();
    expect(folder("docs").getAttribute("aria-selected")).toBe("false");
  });

  it("selects a folder without toggling it on long press or context menu", () => {
    const { onCollapsedFolderPathsChange } = renderTree();

    act(() => harness.triggers.get("diff-folder-docs-toggle")?.onLongPress?.());
    expect(folder("docs").getAttribute("aria-selected")).toBe("true");

    fireEvent.contextMenu(folder("packages/app/src"));
    expect(folder("packages/app/src").getAttribute("aria-selected")).toBe("true");
    expect(folder("docs").getAttribute("aria-selected")).toBe("false");
    expect(onCollapsedFolderPathsChange).not.toHaveBeenCalled();
  });

  it("brightens a folder's name while hovered", () => {
    renderTree();
    const name = screen.getByTestId("diff-folder-docs-name");
    expect(name.style.opacity).toBe("0.76");

    fireEvent.mouseEnter(folder("docs"));
    expect(name.style.opacity).toBe("1");
    fireEvent.mouseLeave(folder("docs"));
    expect(name.style.opacity).toBe("0.76");
  });

  it("collapses a folder together with every folder inside it from the menu", () => {
    const { onCollapsedFolderPathsChange } = renderTree({ collapsedFolderPaths: ["docs"] });

    fireEvent.click(folderAction("packages/app/src", "onCollapseFolder")!);

    expect(onCollapsedFolderPathsChange).toHaveBeenCalledWith([
      "docs",
      "packages/app/src",
      "packages/app/src/components",
    ]);
    // An already collapsed folder has nothing further to collapse.
    expect(folderAction("docs", "onCollapseFolder")).toBeNull();
  });

  it("offers the host's folder actions with the folder's full path", () => {
    const mode = {
      kind: "working",
      onCopyPath: vi.fn(),
      onCopyRelativePath: vi.fn(),
      onReveal: vi.fn(),
      revealTargetName: "Finder",
      onDuplicate: vi.fn(),
      onRevert: vi.fn(),
    } satisfies WorkingDiffMode;
    renderTree({}, mode);
    const dirPath = "packages/app/src/components";

    expect(screen.getByTestId(`diff-folder-${dirPath}-menu`).dataset.fileKind).toBe("directory");
    expect(screen.getByTestId(`diff-folder-${dirPath}-menu`).dataset.revealTarget).toBe("Finder");
    for (const action of [
      "onCopyPath",
      "onCopyRelativePath",
      "onReveal",
      "onDuplicate",
      "onRevert",
    ]) {
      fireEvent.click(folderAction(dirPath, action)!);
    }

    expect(mode.onCopyPath).toHaveBeenCalledWith(dirPath);
    expect(mode.onCopyRelativePath).toHaveBeenCalledWith(dirPath);
    expect(mode.onReveal).toHaveBeenCalledWith(dirPath);
    expect(mode.onDuplicate).toHaveBeenCalledWith(dirPath);
    expect(mode.onRevert).toHaveBeenCalledWith(dirPath);
  });

  it("offers no folder actions the host does not provide", () => {
    renderTree();

    expect(folderAction("docs", "onCopyPath")).toBeNull();
    expect(folderAction("docs", "onRevert")).toBeNull();
    expect(folderAction("docs", "onCollapseFolder")).not.toBeNull();
  });

  it("selects a file and reports it to the host", () => {
    const { onSelectFile } = renderTree();

    fireEvent.click(fileRowNamed("button.tsx"));

    expect(onSelectFile).toHaveBeenCalledWith("packages/app/src/components/button.tsx");
    expect(fileRowNamed("button.tsx").getAttribute("aria-selected")).toBe("true");
    expect(fileRowNamed("index.ts").getAttribute("aria-selected")).toBe("false");
  });

  it("passes the working diff's file actions to each file row", () => {
    const onOpenFile = vi.fn();
    renderTree({}, { kind: "working", onOpenFile });
    const row = fileRowNamed("guide.md");
    const menu = screen.getByTestId(`${row.dataset.testid?.replace("-toggle", "")}-menu`);

    fireEvent.click(within(menu).getAllByRole("button")[0]);

    expect(onOpenFile).toHaveBeenCalledWith("docs/guide.md");
  });
});

describe("JumpToFile", () => {
  it("opens the changed files in a sheet and jumps to the chosen one", () => {
    const onSelectFile = vi.fn();
    render(<JumpToFile files={files} mode={{ kind: "working" }} onSelectFile={onSelectFile} />);

    const action = screen.getByTestId("changes-jump-to-file");
    expect(action.getAttribute("aria-label")).toBe("Jump to file");
    expect(screen.queryByTestId("changes-jump-to-file-sheet")).toBeNull();

    fireEvent.click(action);
    expect(
      within(screen.getByTestId("changes-jump-to-file-sheet")).getByText("Jump to file"),
    ).toBeTruthy();
    fireEvent.click(fileRowNamed("index.ts"));

    expect(onSelectFile).toHaveBeenCalledWith("packages/app/src/index.ts");
    expect(screen.queryByTestId("changes-jump-to-file-sheet")).toBeNull();
  });

  it("always reopens fully expanded, forgetting folders collapsed last time", () => {
    render(<JumpToFile files={files} mode={{ kind: "working" }} onSelectFile={vi.fn()} />);

    fireEvent.click(screen.getByTestId("changes-jump-to-file"));
    fireEvent.click(folder("docs"));
    expect(screen.queryByText("guide.md")).toBeNull();

    fireEvent.click(screen.getByTestId("sheet-close"));
    expect(screen.queryByTestId("changes-jump-to-file-sheet")).toBeNull();
    fireEvent.click(screen.getByTestId("changes-jump-to-file"));

    expect(screen.getByText("guide.md")).toBeTruthy();
  });
});
