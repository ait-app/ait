/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  collectAllTabs,
  useWorkspaceLayoutStore,
  type SheetTab,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { SheetTabs } from "./sheet-tabs";

interface SheetDouble {
  present: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  snapToIndex: ReturnType<typeof vi.fn>;
  onChange: (index: number) => void;
}

const h = vi.hoisted(() => ({
  sheets: [] as unknown[],
  backPressHandlers: [] as Array<() => boolean>,
  screenFocused: true,
  descriptors: new Map<string, unknown>(),
  paneContents: new Map<string, unknown>(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("@/components/ui/isolated-bottom-sheet-modal", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  const IsolatedBottomSheetModal = ReactModule.forwardRef(function SheetModalDouble(
    props: {
      children: ReactNode;
      handleComponent: React.ComponentType;
      onChange: (index: number) => void;
      enableDismissOnClose: boolean;
    },
    ref: React.Ref<unknown>,
  ) {
    const [double] = ReactModule.useState(() => {
      const created = {
        present: vi.fn(),
        close: vi.fn(),
        snapToIndex: vi.fn(),
        onChange: props.onChange,
      };
      h.sheets.push(created);
      return created;
    });
    double.onChange = props.onChange;
    ReactModule.useImperativeHandle(ref, () => double, [double]);
    const Handle = props.handleComponent;
    return (
      <section data-testid="sheet" data-dismiss-on-close={String(props.enableDismissOnClose)}>
        <Handle />
        {props.children}
      </section>
    );
  });
  return {
    IsolatedBottomSheetModal,
    systemBackPress: {
      subscribe: (handler: () => boolean) => {
        h.backPressHandlers.push(handler);
        return () => {
          h.backPressHandlers.splice(h.backPressHandlers.indexOf(handler), 1);
        };
      },
    },
  };
});

vi.mock("@/components/adaptive-modal-sheet", () => ({
  SheetBackground: () => null,
  SheetHandle: ({ children }: { children: ReactNode }) => <>{children}</>,
  SheetHeaderView: ({
    header,
    onClose,
    testID,
  }: {
    header: { title: string; leading: ReactNode; actions?: ReactNode };
    onClose: () => void;
    testID: string;
  }) => (
    <header data-testid={testID}>
      {header.leading}
      <h2>{header.title}</h2>
      {header.actions}
      <button type="button" data-testid="sheet-close" onClick={onClose} />
    </header>
  ),
  SheetHeaderIconButton: ({
    accessibilityLabel,
    onPress,
    testID,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
    testID: string;
  }) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel} onClick={onPress} />
  ),
}));

vi.mock("@react-navigation/native", () => ({ useIsFocused: () => h.screenFocused }));

vi.mock("@/panels/register-panels", () => ({ ensurePanelsRegistered: vi.fn() }));

vi.mock("@/panels/panel-registry", () => ({
  getPanelRegistration: (kind: string) =>
    kind === "commit_diff"
      ? null
      : {
          kind,
          useDescriptor: (_target: unknown, context: { tabId: string }) =>
            h.descriptors.get(context.tabId),
        },
}));

vi.mock("@/screens/workspace/workspace-pane-content", () => ({
  WorkspacePaneContent: ({
    content,
    isWorkspaceFocused,
    isPaneFocused,
  }: {
    content: { key: string };
    isWorkspaceFocused: boolean;
    isPaneFocused: boolean;
  }) => (
    <div
      data-testid={`pane-${content.key}`}
      data-workspace-focused={String(isWorkspaceFocused)}
      data-pane-focused={String(isPaneFocused)}
    />
  ),
}));

// The shared icon stub has no Maximize2, the sheet's "open as tab" glyph.
vi.mock("lucide-react-native", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("lucide-react-native")),
  Maximize2: () => null,
}));

const WORKSPACE_KEY = "server-1:ws-1";

function PanelGlyph({ size }: { size: number }) {
  return <span data-testid="panel-glyph" data-size={String(size)} />;
}

function sheet(
  tabId: string,
  target: WorkspaceTabTarget,
  options: { openAsTab?: boolean; label?: string } = {},
): SheetTab {
  h.descriptors.set(tabId, { label: options.label ?? `${tabId} title`, icon: PanelGlyph });
  return {
    tab: { tabId, target, createdAt: 1, state: { scrollTop: 4 } },
    policy: { openAsTab: options.openAsTab ?? false },
    parentTabId: null,
  };
}

function setSheets(sheets: SheetTab[]): void {
  act(() => {
    useWorkspaceLayoutStore.setState({ sheetsByWorkspace: { [WORKSPACE_KEY]: sheets } });
  });
}

function doubles(): SheetDouble[] {
  return h.sheets as SheetDouble[];
}

function renderSheets(
  options: { workspaceKey?: string | null; isWorkspaceFocused?: boolean } = {},
) {
  const buildContent = vi.fn((tab: WorkspaceTabDescriptor) => {
    h.paneContents.set(tab.tabId, tab);
    return { key: tab.tabId, Component: () => null, paneContextValue: {} as never };
  });
  const onCloseTab = vi.fn(async (_tabId: string) => undefined);
  const view = render(
    <SheetTabs
      workspaceKey={options.workspaceKey === undefined ? WORKSPACE_KEY : options.workspaceKey}
      serverId="server-1"
      workspaceId="ws-1"
      isWorkspaceFocused={options.isWorkspaceFocused ?? true}
      buildContent={buildContent}
      onCloseTab={onCloseTab}
    />,
  );
  return { buildContent, onCloseTab, view };
}

async function reportClosed(double: SheetDouble): Promise<void> {
  await act(async () => {
    double.onChange(-1);
  });
}

const fileSheet = () => sheet("tab-file", { kind: "file", path: "/repo/app/main.ts" });
const subagentSheet = () =>
  sheet("tab-sub", { kind: "agent", agentId: "agent-child" }, { openAsTab: true });

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.sheets.length = 0;
  h.backPressHandlers.length = 0;
  h.screenFocused = true;
  h.descriptors.clear();
  h.paneContents.clear();
});

afterEach(() => {
  cleanup();
  useWorkspaceLayoutStore.setState({ sheetsByWorkspace: {}, layoutByWorkspace: {} });
  vi.unstubAllGlobals();
});

describe("SheetTabs", () => {
  it("presents one sheet per sheet tab and focuses only the one on top", () => {
    setSheets([fileSheet(), subagentSheet()]);
    const { buildContent } = renderSheets();

    expect(doubles()).toHaveLength(2);
    for (const double of doubles()) expect(double.present).toHaveBeenCalledOnce();
    const [below, top] = screen.getAllByTestId("sheet-tab-body");
    expect(below.getAttribute("aria-label")).toBe("tab-file title");
    expect(below.getAttribute("role")).toBe("dialog");
    expect(within(below).getByTestId("pane-tab-file").getAttribute("data-pane-focused")).toBe(
      "false",
    );
    expect(within(top).getByTestId("pane-tab-sub").getAttribute("data-pane-focused")).toBe("true");
    expect(within(top).getByTestId("pane-tab-sub").getAttribute("data-workspace-focused")).toBe(
      "true",
    );
    expect(buildContent).toHaveBeenCalledWith({
      key: "tab-file",
      tabId: "tab-file",
      kind: "file",
      target: { kind: "file", path: "/repo/app/main.ts" },
      state: { scrollTop: 4 },
    });
    // A dismissed sheet keeps its content so a declined close can bring it back.
    expect(screen.getAllByTestId("sheet")[0].getAttribute("data-dismiss-on-close")).toBe("false");
  });

  it("titles each sheet from its panel and offers Open as tab only where the panel allows", () => {
    setSheets([fileSheet(), subagentSheet()]);
    renderSheets();
    const [fileHeader, subagentHeader] = screen.getAllByTestId("sheet-tab-header");

    expect(within(fileHeader).getByRole("heading").textContent).toBe("tab-file title");
    expect(within(fileHeader).getByTestId("panel-glyph").getAttribute("data-size")).toBe("16");
    expect(within(fileHeader).queryByTestId("sheet-tab-open-as-tab")).toBeNull();
    expect(
      within(subagentHeader).getByTestId("sheet-tab-open-as-tab").getAttribute("aria-label"),
    ).toBe(i18n.t("workspace.sheet.openAsTab"));
  });

  it("follows a panel title that changes while its sheet is open", () => {
    setSheets([fileSheet()]);
    const { view } = renderSheets();
    h.descriptors.set("tab-file", { label: "renamed.ts", icon: PanelGlyph });

    view.rerender(
      <SheetTabs
        workspaceKey={WORKSPACE_KEY}
        serverId="server-1"
        workspaceId="ws-1"
        isWorkspaceFocused
        buildContent={() => ({
          key: "tab-file",
          Component: () => null,
          paneContextValue: {} as never,
        })}
        onCloseTab={async () => undefined}
      />,
    );

    expect(screen.getByRole("heading").textContent).toBe("renamed.ts");
    expect(doubles()).toHaveLength(1);
  });

  it("slides the sheet down on Close and runs the guarded tab close once it is down", async () => {
    setSheets([fileSheet()]);
    const { onCloseTab } = renderSheets();
    onCloseTab.mockImplementation(async () => {
      useWorkspaceLayoutStore.setState({ sheetsByWorkspace: {} });
    });
    const [double] = doubles();

    fireEvent.click(screen.getByTestId("sheet-close"));
    expect(double.close).toHaveBeenCalledOnce();
    expect(onCloseTab).not.toHaveBeenCalled();

    await reportClosed(double);

    expect(onCloseTab).toHaveBeenCalledWith("tab-file");
    expect(double.snapToIndex).not.toHaveBeenCalled();
    expect(screen.queryByTestId("sheet-tab-body")).toBeNull();
  });

  it("brings the sheet back up when the user keeps its unsaved changes", async () => {
    setSheets([fileSheet()]);
    const { onCloseTab } = renderSheets();
    const [double] = doubles();

    await reportClosed(double);

    expect(onCloseTab).toHaveBeenCalledWith("tab-file");
    expect(double.snapToIndex).toHaveBeenCalledWith(0);
    expect(screen.getByTestId("sheet-tab-body")).toBeTruthy();
  });

  it("ignores sheet movements that are not a close", () => {
    setSheets([fileSheet()]);
    const { onCloseTab } = renderSheets();

    act(() => {
      doubles()[0].onChange(0);
    });

    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it("does not close the tab again when an unmounting sheet reports that it slid away", async () => {
    setSheets([fileSheet()]);
    const { onCloseTab } = renderSheets();
    const [double] = doubles();
    const reportStaleClose = double.onChange;

    setSheets([]);
    await act(async () => {
      reportStaleClose(-1);
    });

    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it("moves a sheet's tab into the workspace when Open as tab is pressed", () => {
    act(() => {
      useWorkspaceLayoutStore.getState().openTab({
        workspaceKey: WORKSPACE_KEY,
        target: { kind: "notebook" },
        intent: "reveal",
      });
    });
    setSheets([subagentSheet()]);
    renderSheets();

    fireEvent.click(screen.getByTestId("sheet-tab-open-as-tab"));

    const state = useWorkspaceLayoutStore.getState();
    expect(state.sheetsByWorkspace[WORKSPACE_KEY] ?? []).toEqual([]);
    expect(
      collectAllTabs(state.layoutByWorkspace[WORKSPACE_KEY].root).map((tab) => tab.target),
    ).toContainEqual({ kind: "agent", agentId: "agent-child" });
    expect(screen.queryByTestId("sheet-tab-body")).toBeNull();
  });

  it("closes only the top sheet on the system back press", () => {
    setSheets([fileSheet(), subagentSheet()]);
    renderSheets();
    const [below, top] = doubles();
    expect(h.backPressHandlers).toHaveLength(1);

    let handled = false;
    act(() => {
      handled = h.backPressHandlers[0]();
    });

    expect(handled).toBe(true);
    expect(top.close).toHaveBeenCalledOnce();
    expect(below.close).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a background workspace", isWorkspaceFocused: false, screenFocused: true },
    { name: "a covered screen", isWorkspaceFocused: true, screenFocused: false },
  ])("leaves the back press alone for $name", ({ isWorkspaceFocused, screenFocused }) => {
    h.screenFocused = screenFocused;
    setSheets([fileSheet()]);
    renderSheets({ isWorkspaceFocused });

    expect(h.backPressHandlers).toHaveLength(0);
    // Back ownership needs the screen in front; pane focus only follows the workspace.
    expect(screen.getByTestId("pane-tab-file").getAttribute("data-pane-focused")).toBe(
      String(isWorkspaceFocused),
    );
  });

  it("shows no sheets without a workspace", () => {
    setSheets([fileSheet()]);
    renderSheets({ workspaceKey: null });

    expect(screen.queryByTestId("sheet")).toBeNull();
  });

  it("fails loudly for a sheet whose panel kind is not registered", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    setSheets([sheet("tab-commit", { kind: "commit_diff", sha: "abc" })]);

    expect(() => renderSheets()).toThrow("No panel registration for kind: commit_diff");
  });
});
