// @vitest-environment jsdom
import React, { type CSSProperties, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { treeRowPaddingLeft } from "@/components/tree-primitives";
import { DocumentFileHeader } from "@/git/diff-document/document-file-header";
import type { DiffFileSection, WorkingDiffMode } from "@/git/diff-document/types";
import type { ParsedDiffFile } from "@/git/use-diff-query";
import { FileHeader } from "./file-header";

interface TriggerProps {
  testID?: string;
  onLongPress?: () => void;
}

const harness = vi.hoisted(() => ({
  trigger: null as unknown,
  dragSource: null as unknown,
}));

vi.mock("@/attachments/use-workspace-file-drag-source", () => ({
  useWorkspaceFileDragSource: (input: unknown) => {
    harness.dragSource = input;
    return undefined;
  },
}));
vi.mock("@/components/file-change-icon", () => ({
  FileChangeIcon: ({ change }: { change: string }) => (
    <span data-testid="change-icon" data-change={change} />
  ),
}));
vi.mock("@/components/material-file-icon", () => ({
  MaterialFileIcon: ({ fileName }: { fileName: string }) => (
    <span data-testid="file-icon" data-file={fileName} />
  ),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <div data-testid="tooltip">{children}</div>
  ),
}));
vi.mock("@/components/ui/context-menu", async () => {
  const { StyleSheet } = await import("react-native");
  return {
    ContextMenu: ({ children }: { children: ReactNode }) => children,
    ContextMenuTrigger: (props: {
      children: ReactNode;
      testID?: string;
      style: (state: { pressed: boolean }) => unknown;
      accessibilityLabel?: string;
      "aria-expanded"?: boolean;
      "aria-selected"?: boolean;
      onPress?: () => void;
      onPressIn?: () => void;
      onPressOut?: () => void;
      onLongPress?: () => void;
      onContextMenu?: () => void;
    }) => {
      harness.trigger = props;
      return (
        <div
          data-testid={props.testID}
          aria-label={props.accessibilityLabel}
          aria-expanded={props["aria-expanded"]}
          aria-selected={props["aria-selected"]}
          style={StyleSheet.flatten(props.style({ pressed: false }) as never) as CSSProperties}
          onClick={props.onPress}
          onMouseDown={props.onPressIn}
          onMouseUp={props.onPressOut}
          onContextMenu={props.onContextMenu}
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
      data-file-exists={String(props.fileExists)}
      data-reveal-target={String(props.revealTargetName)}
    >
      {Object.entries(props)
        .filter(([name, value]) => name.startsWith("on") && typeof value === "function")
        .map(([name, value]) => (
          <button key={name} data-testid={`menu-${name}`} onClick={value as () => void} />
        ))}
    </div>
  ),
}));

function diffFile(overrides: Partial<ParsedDiffFile> = {}): ParsedDiffFile {
  return {
    path: "src/git/pane.tsx",
    isNew: false,
    isDeleted: false,
    additions: 1200,
    deletions: 4,
    hunks: [],
    ...overrides,
  };
}

function longPress() {
  act(() => (harness.trigger as TriggerProps).onLongPress?.());
}

function hover(element: HTMLElement, entering: boolean) {
  if (entering) fireEvent.pointerEnter(element);
  else fireEvent.pointerLeave(element);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.trigger = null;
  harness.dragSource = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FileHeader in a diff document", () => {
  it("shows the file name, its directory, the change size and the change kind", () => {
    render(<FileHeader file={diffFile()} bodyVisible testID="file" />);

    expect(screen.getByTestId("file-name").textContent).toBe("pane.tsx");
    expect(screen.getByTestId("file-header-content").textContent).toContain(" src/git");
    expect(screen.getByTestId("file-stat").textContent).toBe("+1.2k-4");
    expect(screen.getByTestId("change-icon").dataset.change).toBe("modified");
    expect(screen.getByTestId("tooltip").textContent).toBe("src/git/pane.tsx");
    expect(screen.queryByTestId("file-icon")).toBeNull();
  });

  it.each([
    [{ isNew: true }, "added"],
    [{ isDeleted: true }, "deleted"],
  ] as const)("marks a file with %o as %s", (overrides, change) => {
    render(<FileHeader file={diffFile(overrides)} bodyVisible testID="file" />);

    expect(screen.getByTestId("change-icon").dataset.change).toBe(change);
  });

  it("reports whether the file's body is expanded", () => {
    const { rerender } = render(<FileHeader file={diffFile()} bodyVisible testID="file" />);
    expect(screen.getByTestId("file-toggle").getAttribute("aria-expanded")).toBe("true");

    rerender(<FileHeader file={diffFile()} bodyVisible={false} isSelected testID="file" />);
    const toggle = screen.getByTestId("file-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-selected")).toBe("true");
    // Selection alone does not highlight a document header; hover does.
    expect(toggle.style.backgroundColor).toBe("");
    hover(screen.getByTestId("file"), true);
    expect(screen.getByTestId("file-toggle").style.backgroundColor).toBe("rgb(250, 250, 250)");
  });

  it("selects and activates the file on press", () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(
      <FileHeader
        file={diffFile()}
        bodyVisible
        testID="file"
        onSelect={onSelect}
        onActivate={onActivate}
      />,
    );

    fireEvent.mouseDown(screen.getByTestId("file-toggle"));
    fireEvent.click(screen.getByTestId("file-toggle"));

    expect(onSelect).toHaveBeenCalledWith("src/git/pane.tsx");
    expect(onActivate).toHaveBeenCalledWith("src/git/pane.tsx");
  });

  it("only selects on a long press, and swallows the press that ends it", () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(
      <FileHeader
        file={diffFile()}
        bodyVisible
        testID="file"
        onSelect={onSelect}
        onActivate={onActivate}
      />,
    );

    fireEvent.mouseDown(screen.getByTestId("file-toggle"));
    longPress();
    fireEvent.click(screen.getByTestId("file-toggle"));

    expect(onSelect).toHaveBeenCalledOnce();
    expect(onActivate).not.toHaveBeenCalled();

    // The next ordinary press activates again.
    fireEvent.mouseDown(screen.getByTestId("file-toggle"));
    fireEvent.click(screen.getByTestId("file-toggle"));
    expect(onActivate).toHaveBeenCalledOnce();
  });

  it("selects without activating when the context menu opens", () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(
      <FileHeader
        file={diffFile()}
        bodyVisible
        testID="file"
        onSelect={onSelect}
        onActivate={onActivate}
      />,
    );

    fireEvent.contextMenu(screen.getByTestId("file-toggle"));

    expect(onSelect).toHaveBeenCalledWith("src/git/pane.tsx");
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("reports itself active while hovered or pressed", () => {
    const onActiveChange = vi.fn();
    render(
      <FileHeader file={diffFile()} bodyVisible testID="file" onActiveChange={onActiveChange} />,
    );

    hover(screen.getByTestId("file"), true);
    hover(screen.getByTestId("file"), false);
    fireEvent.mouseDown(screen.getByTestId("file-toggle"));
    fireEvent.mouseUp(screen.getByTestId("file-toggle"));

    expect(onActiveChange.mock.calls.map(([active]) => active)).toEqual([true, false, true, false]);
  });

  it("forwards each offered file action with the file's path", () => {
    const actions = {
      onOpenFile: vi.fn(),
      onOpenToSide: vi.fn(),
      onAddToChat: vi.fn(),
      onCopyPath: vi.fn(),
      onCopyRelativePath: vi.fn(),
      onReveal: vi.fn(),
      onDownload: vi.fn(),
      onDuplicate: vi.fn(),
      onRevert: vi.fn(),
    };
    render(
      <FileHeader
        file={diffFile({ oldPath: "src/git/old-pane.tsx" })}
        bodyVisible
        testID="file"
        revealTargetName="Finder"
        {...actions}
      />,
    );

    const menu = screen.getByTestId("file-menu");
    expect(menu.dataset.fileKind).toBe("file");
    expect(menu.dataset.fileExists).toBe("true");
    expect(menu.dataset.revealTarget).toBe("Finder");
    for (const name of Object.keys(actions)) fireEvent.click(screen.getByTestId(`menu-${name}`));

    for (const [name, action] of Object.entries(actions)) {
      if (name === "onRevert") continue;
      expect(action, name).toHaveBeenCalledWith("src/git/pane.tsx");
    }
    // Discarding a rename has to restore the old path too.
    expect(actions.onRevert).toHaveBeenCalledWith("src/git/pane.tsx", "src/git/old-pane.tsx");
  });

  it("offers only the actions its host provides, and no duplicate for a deleted file", () => {
    render(
      <FileHeader
        file={diffFile({ isDeleted: true })}
        bodyVisible
        testID="file"
        onCopyPath={vi.fn()}
        onDuplicate={vi.fn()}
      />,
    );

    expect(screen.getByTestId("file-menu").dataset.fileExists).toBe("false");
    expect(screen.getByTestId("menu-onCopyPath")).toBeTruthy();
    expect(screen.queryByTestId("menu-onDuplicate")).toBeNull();
    expect(screen.queryByTestId("menu-onOpenFile")).toBeNull();
    expect(screen.queryByTestId("menu-onRevert")).toBeNull();
  });

  it("makes the file draggable into the workspace, except when it was deleted", () => {
    const scope = { serverId: "server-1", workspaceId: "workspace-1" };
    const { rerender } = render(
      <FileHeader file={diffFile()} bodyVisible workspaceFileDragScope={scope} />,
    );
    expect(harness.dragSource).toEqual({
      enabled: true,
      disabled: false,
      path: "src/git/pane.tsx",
      ...scope,
    });

    rerender(<FileHeader file={diffFile({ isDeleted: true })} bodyVisible />);
    expect(harness.dragSource).toEqual({
      enabled: true,
      disabled: true,
      workspaceId: null,
      path: "src/git/pane.tsx",
    });
  });

  it("is inert when not interactive", () => {
    const onSelect = vi.fn();
    const onActiveChange = vi.fn();
    render(
      <FileHeader
        file={diffFile()}
        bodyVisible
        interactive={false}
        testID="file"
        onSelect={onSelect}
        onActiveChange={onActiveChange}
        onCopyPath={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("file-toggle")).toBeNull();
    expect(screen.queryByTestId("file-menu")).toBeNull();
    expect(screen.getByTestId("file-name").textContent).toBe("pane.tsx");
    hover(screen.getByTestId("file"), true);
    expect(onActiveChange).not.toHaveBeenCalled();
    expect(harness.dragSource).toMatchObject({ enabled: false });
  });

  it("becomes a labelled hit area when the canvas draws the header", () => {
    render(<FileHeader file={diffFile()} bodyVisible canvasRendered testID="file" />);

    expect(screen.queryByTestId("file-name")).toBeNull();
    expect(screen.queryByTestId("file-stat")).toBeNull();
    const toggle = screen.getByTestId("file-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("src/git/pane.tsx, +1.2k, -4");
    expect(toggle.style.backgroundColor).toBe("transparent");
  });
});

describe("FileHeader as a tree row", () => {
  it("shows a file icon instead of the directory and indents by depth", () => {
    render(
      <FileHeader
        file={diffFile()}
        bodyVisible={false}
        showsBodyState={false}
        showDir={false}
        depth={2}
        testID="row"
      />,
    );

    expect(screen.getByTestId("file-icon").dataset.file).toBe("pane.tsx");
    expect(screen.getByTestId("row-header-content").textContent).not.toContain("src/git");
    const toggle = screen.getByTestId("row-toggle");
    expect(toggle.style.paddingLeft).toBe(`${treeRowPaddingLeft(2)}px`);
    // A tree row has no body to expand.
    expect(toggle.hasAttribute("aria-expanded")).toBe(false);
  });

  it("highlights the selected row and brightens its name on hover", () => {
    const { rerender } = render(
      <FileHeader
        file={diffFile()}
        bodyVisible={false}
        showsBodyState={false}
        showDir={false}
        testID="row"
      />,
    );
    expect(screen.getByTestId("row-toggle").style.backgroundColor).toBe("");
    expect(screen.getByTestId("row-name").style.opacity).toBe("0.76");

    hover(screen.getByTestId("row"), true);
    expect(screen.getByTestId("row-name").style.opacity).toBe("1");
    hover(screen.getByTestId("row"), false);

    rerender(
      <FileHeader
        file={diffFile()}
        bodyVisible={false}
        showsBodyState={false}
        showDir={false}
        isSelected
        testID="row"
      />,
    );
    expect(screen.getByTestId("row-toggle").style.backgroundColor).not.toBe("");
  });
});

describe("DocumentFileHeader", () => {
  function section(overrides: Partial<DiffFileSection> = {}): DiffFileSection {
    return {
      file: diffFile(),
      fileIndex: 3,
      path: "src/git/pane.tsx",
      top: 0,
      headerHeight: 30,
      bodyTop: 30,
      bodyHeight: 90,
      bottom: 120,
      gutterWidth: 28,
      contentWidth: 800,
      rowStart: 0,
      rowEnd: 5,
      isCollapsed: false,
      ...overrides,
    };
  }

  it("toggles the file and offers the working diff's actions", () => {
    const onToggleFile = vi.fn();
    const onSelectPath = vi.fn();
    const mode: WorkingDiffMode = { kind: "working", onCopyPath: vi.fn(), onRevert: vi.fn() };
    render(
      <DocumentFileHeader
        file={section()}
        selectedPath="src/git/pane.tsx"
        mode={mode}
        onToggleFile={onToggleFile}
        onSelectPath={onSelectPath}
      />,
    );

    const toggle = screen.getByTestId("diff-file-3-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(toggle);
    expect(onSelectPath).toHaveBeenCalledWith("src/git/pane.tsx");
    expect(onToggleFile).toHaveBeenCalledWith("src/git/pane.tsx");

    fireEvent.click(screen.getByTestId("menu-onCopyPath"));
    expect(mode.onCopyPath).toHaveBeenCalledWith("src/git/pane.tsx");
    expect(screen.queryByTestId("menu-onOpenFile")).toBeNull();
  });

  it("reflects a collapsed, unselected file", () => {
    render(
      <DocumentFileHeader
        file={section({ isCollapsed: true })}
        selectedPath="src/other.ts"
        mode={{ kind: "working" }}
        onToggleFile={vi.fn()}
        onSelectPath={vi.fn()}
      />,
    );

    const toggle = screen.getByTestId("diff-file-3-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-selected")).toBe("false");
  });

  it("is a static header in a commit diff, which has nothing to collapse", () => {
    const onToggleFile = vi.fn();
    render(
      <DocumentFileHeader
        file={section()}
        selectedPath={null}
        mode={{ kind: "commit" }}
        onToggleFile={onToggleFile}
        onSelectPath={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("diff-file-3-toggle")).toBeNull();
    expect(screen.queryByTestId("diff-file-3-menu")).toBeNull();
    expect(screen.getByTestId("diff-file-3-name").textContent).toBe("pane.tsx");
  });

  it("re-renders for a new action handler but not for an unrelated mode change", () => {
    const first = vi.fn();
    const second = vi.fn();
    const props = {
      file: section(),
      selectedPath: null,
      onToggleFile: vi.fn(),
      onSelectPath: vi.fn(),
    };
    const { rerender } = render(
      <DocumentFileHeader {...props} mode={{ kind: "working", onCopyPath: first }} />,
    );

    // A new focus request leaves every header as it was.
    rerender(
      <DocumentFileHeader
        {...props}
        mode={{ kind: "working", onCopyPath: first, focusPath: "src/x.ts", onOpenFile: undefined }}
      />,
    );
    const triggerAfterFocus = harness.trigger;
    rerender(
      <DocumentFileHeader
        {...props}
        mode={{ kind: "working", onCopyPath: first, focusPath: "src/y.ts" }}
      />,
    );
    expect(harness.trigger).toBe(triggerAfterFocus);

    rerender(<DocumentFileHeader {...props} mode={{ kind: "working", onCopyPath: second }} />);
    fireEvent.click(screen.getByTestId("menu-onCopyPath"));
    expect(second).toHaveBeenCalledWith("src/git/pane.tsx");
    expect(first).not.toHaveBeenCalled();
  });
});
