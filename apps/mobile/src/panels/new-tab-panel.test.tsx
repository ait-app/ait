/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelDescriptor } from "@/panels/panel-registry";

interface LaunchItem {
  id: string;
  label: string;
  disabled?: boolean;
  Icon?: React.ComponentType<{ size: number; color: string }>;
  terminalIconKey?: string;
  shortcutActionId?: string;
  launch: ReturnType<typeof vi.fn>;
}

interface LaunchGroup {
  id: string;
  label?: string;
  accessory?: { label: string; run: () => void };
  items: LaunchItem[];
}

interface KeyboardHandlerInput {
  handlerId: string;
  actions: string[];
  enabled: boolean;
  priority: number;
  handle: (action: { id: string }) => boolean;
}

const h = vi.hoisted(() => ({
  web: true,
  host: "main" as string,
  interactive: true,
  focusPane: null as unknown as () => void,
  groups: [] as unknown[],
  catalogInput: null as unknown,
  keyboard: null as unknown,
  shortcuts: {} as Record<string, string[] | undefined>,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/terminal-profile-icon", () => ({
  TerminalProfileIcon: (props: { iconKey: string }) => (
    <span data-testid={`terminal-icon-${props.iconKey}`} />
  ),
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: (props: { chord: string[] }) => (
    <span data-testid="shortcut">{props.chord.join("+")}</span>
  ),
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return h.web;
  },
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: (actionId: string) => h.shortcuts[actionId] ?? null,
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (input: unknown) => {
    h.keyboard = input;
  },
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({ host: h.host, serverId: "host-a", tabId: "tab-1" }),
  usePaneFocus: () => ({ isInteractive: h.interactive, focusPane: h.focusPane }),
}));
vi.mock("@/workspace-tabs/launcher", () => ({
  useWorkspaceTabLaunchCatalog: (input: unknown) => {
    h.catalogInput = input;
    return h.groups;
  },
}));

const { newTabPanelRegistration } = await import("./new-tab-panel");
const NewTabPanel = newTabPanelRegistration.component;

function item(id: string, overrides: Partial<LaunchItem> = {}): LaunchItem {
  return { id, label: `Open ${id}`, launch: vi.fn(), ...overrides };
}

function setGroups(groups: LaunchGroup[]): void {
  h.groups = groups;
}

function row(id: string): HTMLElement {
  return screen.getByTestId(`workspace-new-tab-${id}`);
}

function keyboard(): KeyboardHandlerInput {
  return h.keyboard as KeyboardHandlerInput;
}

let agent: LaunchItem;
let terminal: LaunchItem;
let browser: LaunchItem;
let animationFrames: Array<() => void>;

beforeEach(() => {
  vi.stubGlobal("React", React);
  animationFrames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    animationFrames.push(callback);
    return animationFrames.length;
  });
  h.web = true;
  h.host = "main";
  h.interactive = true;
  h.focusPane = vi.fn();
  h.catalogInput = null;
  h.keyboard = null;
  h.shortcuts = {};
  agent = item("agent");
  terminal = item("terminal");
  browser = item("browser");
  setGroups([{ id: "create", items: [agent, terminal, browser] }]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("new tab descriptor", () => {
  it("names the tab after the new-tab action", () => {
    let descriptor: PanelDescriptor | null = null;
    function Probe() {
      descriptor = newTabPanelRegistration.useDescriptor({ kind: "new_tab" } as never, {
        serverId: "host-a",
        workspaceId: "workspace-a",
        tabId: "tab-1",
      });
      return null;
    }
    render(<Probe />);

    expect(descriptor).toMatchObject({
      label: "workspace.tabs.actions.newTab",
      subtitle: "workspace.tabs.actions.newTab",
      tooltip: "workspace.tabs.actions.newTab",
      titleState: "ready",
      statusBucket: null,
    });
  });
});

describe("NewTabPanel launcher", () => {
  it("lists what a main pane can open", () => {
    render(<NewTabPanel />);

    expect(h.catalogInput).toEqual({
      serverId: "host-a",
      purpose: "primary",
      host: "main",
      surface: "panel",
    });
    expect(row("agent").textContent).toBe("Open agent");
    expect(row("agent").getAttribute("aria-label")).toBe("Open agent");
    expect(row("browser")).toBeTruthy();
  });

  it("lists supporting views in the explorer pane", () => {
    h.host = "explorer";
    render(<NewTabPanel />);

    expect(h.catalogInput).toMatchObject({ purpose: "supporting", host: "explorer" });
  });

  it("replaces this tab with the chosen entry", () => {
    render(<NewTabPanel />);

    fireEvent.click(row("terminal"));

    expect(terminal.launch).toHaveBeenCalledWith({ kind: "replace", tabId: "tab-1" });
    expect(agent.launch).not.toHaveBeenCalled();
  });

  it("does not launch a disabled entry", () => {
    const unavailable = item("browser", { disabled: true });
    setGroups([{ id: "create", items: [agent, unavailable] }]);
    render(<NewTabPanel />);

    fireEvent.click(row("browser"));

    expect(unavailable.launch).not.toHaveBeenCalled();
  });

  it("shows each entry's icon, terminal profile icon and shortcut when it has one", () => {
    h.shortcuts = { "workspace.agent.new": ["mod", "T"] };
    const Icon = (props: { size: number }) => <svg data-testid="agent-icon" width={props.size} />;
    setGroups([
      {
        id: "create",
        items: [
          item("agent", { Icon, shortcutActionId: "workspace.agent.new" }),
          item("terminal", { shortcutActionId: "workspace.terminal.new" }),
          item("profile-zsh", { terminalIconKey: "zsh" }),
        ],
      },
    ]);
    render(<NewTabPanel />);

    expect(row("agent").querySelector('[data-testid="agent-icon"]')).not.toBeNull();
    expect(row("agent").querySelector('[data-testid="shortcut"]')?.textContent).toBe("mod+T");
    expect(row("terminal").querySelector('[data-testid="shortcut"]')).toBeNull();
    expect(row("profile-zsh").querySelector('[data-testid="terminal-icon-zsh"]')).not.toBeNull();
  });

  it("heads a labelled group and runs its accessory action", () => {
    const run = vi.fn();
    setGroups([
      { id: "create", items: [agent] },
      {
        id: "profiles",
        label: "Terminal profiles",
        accessory: { label: "Edit profiles", run },
        items: [item("profile-zsh")],
      },
      { id: "views", label: "Views", items: [item("files")] },
    ]);
    render(<NewTabPanel />);

    expect(screen.getByText("Terminal profiles")).toBeTruthy();
    expect(screen.getByText("Views")).toBeTruthy();
    const edit = screen.getAllByTestId("workspace-new-tab-edit-terminal-profiles");
    expect(edit).toHaveLength(1);
    expect(edit[0]!.getAttribute("aria-label")).toBe("Edit profiles");

    fireEvent.click(edit[0]!);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("NewTabPanel keyboard and pointer focus", () => {
  it("focuses the first entry when the pane is interactive", () => {
    render(<NewTabPanel />);

    expect(document.activeElement).toBe(row("agent"));
  });

  it.each([
    ["the pane is not interactive", () => (h.interactive = false)],
    ["running outside the web client", () => (h.web = false)],
  ])("leaves focus alone when %s", (_name, arrange) => {
    arrange();
    render(<NewTabPanel />);

    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(row("agent"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(document.body);
  });

  it("moves through the entries with the arrow keys, wrapping at both ends", () => {
    render(<NewTabPanel />);
    const panel = screen.getByTestId("workspace-new-tab-panel");

    fireEvent.keyDown(panel, { key: "ArrowDown" });
    expect(document.activeElement).toBe(row("terminal"));
    fireEvent.keyDown(panel, { key: "ArrowDown" });
    fireEvent.keyDown(panel, { key: "ArrowDown" });
    expect(document.activeElement).toBe(row("agent"));
    fireEvent.keyDown(panel, { key: "ArrowUp" });
    expect(document.activeElement).toBe(row("browser"));
  });

  it("starts from the first entry going down and the last going up when nothing is focused", () => {
    render(<NewTabPanel />);
    const panel = screen.getByTestId("workspace-new-tab-panel");

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(panel, { key: "ArrowDown" });
    expect(document.activeElement).toBe(row("agent"));

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(panel, { key: "ArrowUp" });
    expect(document.activeElement).toBe(row("browser"));
  });

  it("launches the focused entry on Enter and nothing when no entry is focused", () => {
    render(<NewTabPanel />);
    const panel = screen.getByTestId("workspace-new-tab-panel");

    fireEvent.keyDown(panel, { key: "ArrowDown" });
    fireEvent.keyDown(panel, { key: "Enter" });
    expect(terminal.launch).toHaveBeenCalledWith({ kind: "replace", tabId: "tab-1" });

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(panel, { key: "Enter" });
    fireEvent.keyDown(panel, { key: "a" });
    expect(terminal.launch).toHaveBeenCalledTimes(1);
    expect(agent.launch).not.toHaveBeenCalled();
  });

  it("claims the pane on a press and returns focus to the list from empty space", () => {
    render(<NewTabPanel />);
    const panel = screen.getByTestId("workspace-new-tab-panel");
    (document.activeElement as HTMLElement).blur();

    fireEvent.pointerDown(panel);

    expect(h.focusPane).toHaveBeenCalledTimes(1);
    expect(animationFrames).toHaveLength(1);
    animationFrames[0]!();
    expect(document.activeElement).toBe(row("agent"));
  });

  it("claims the pane but leaves focus to the entry that was pressed", () => {
    render(<NewTabPanel />);

    fireEvent.pointerDown(row("terminal"));

    expect(h.focusPane).toHaveBeenCalledTimes(1);
    expect(animationFrames).toHaveLength(0);
  });

  it("stops claiming the pane on presses once it closes", () => {
    const view = render(<NewTabPanel />);
    const panel = screen.getByTestId("workspace-new-tab-panel");

    view.unmount();
    fireEvent.pointerDown(panel);

    expect(h.focusPane).not.toHaveBeenCalled();
  });
});

describe("NewTabPanel workspace shortcuts", () => {
  it("handles new-tab shortcuts only in the interactive main pane", () => {
    const view = render(<NewTabPanel />);
    expect(keyboard()).toMatchObject({ handlerId: "new-tab:tab-1", enabled: true, priority: 250 });
    expect(keyboard().actions).toContain("workspace.tab.target.files");

    h.host = "explorer";
    view.rerender(<NewTabPanel key="explorer" />);
    expect(keyboard().enabled).toBe(false);

    h.host = "main";
    h.interactive = false;
    view.rerender(<NewTabPanel key="inactive" />);
    expect(keyboard().enabled).toBe(false);
  });

  it.each([
    ["workspace.agent.new", "agent"],
    ["workspace.tab.target.agent", "agent"],
    ["workspace.terminal.new", "terminal"],
    ["workspace.browser.new", "browser"],
    ["workspace.tab.target.browser", "browser"],
    ["workspace.tab.target.changes", "changes"],
    ["workspace.tab.target.files", "files"],
  ])("opens the matching entry for %s", (actionId, itemId) => {
    const items = ["agent", "terminal", "browser", "changes", "files"].map((id) => item(id));
    setGroups([{ id: "create", items }]);
    render(<NewTabPanel />);

    expect(keyboard().handle({ id: actionId })).toBe(true);

    for (const entry of items) {
      if (entry.id === itemId) {
        expect(entry.launch).toHaveBeenCalledWith({ kind: "replace", tabId: "tab-1" });
      } else {
        expect(entry.launch).not.toHaveBeenCalled();
      }
    }
  });

  it("opens the diff entry for the changes shortcut when there is no changes entry", () => {
    const diff = item("diff");
    setGroups([{ id: "create", items: [agent, diff] }]);
    render(<NewTabPanel />);

    expect(keyboard().handle({ id: "workspace.tab.target.changes" })).toBe(true);
    expect(diff.launch).toHaveBeenCalledWith({ kind: "replace", tabId: "tab-1" });
  });

  it("passes on shortcuts it has no entry for", () => {
    render(<NewTabPanel />);

    expect(keyboard().handle({ id: "workspace.tab.target.changes" })).toBe(false);
    expect(keyboard().handle({ id: "workspace.tab.target.files" })).toBe(false);
    expect(keyboard().handle({ id: "workspace.tab.close" })).toBe(false);
    expect(agent.launch).not.toHaveBeenCalled();
  });
});
