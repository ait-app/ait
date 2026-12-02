import { describe, expect, it } from "vitest";
import { createDesktopWindowOwner, type OwnedDesktopWindow } from "./desktop-window-owner.js";

interface Target {
  id: string;
}

interface FakeWindow extends OwnedDesktopWindow<Target> {
  visible: boolean;
  minimized: boolean;
  calls: string[];
}

function harness() {
  const windows: FakeWindow[] = [];
  const launches: Array<{ initialRoute: string | null; restoreWindowState: boolean }> = [];
  const sent: Target[] = [];
  let nextId = 1;
  let focused: OwnedDesktopWindow<Target> | null = null;
  let closeWindow = (_id: number) => {};
  const owner = createDesktopWindowOwner<Target>({
    async create(input) {
      launches.push({
        initialRoute: input.initialRoute,
        restoreWindowState: input.restoreWindowState,
      });
      const id = nextId++;
      closeWindow = input.onClosed;
      const window: FakeWindow = {
        webContentsId: id,
        visible: true,
        minimized: false,
        calls: [],
        isDestroyed: () => false,
        isVisible: () => window.visible,
        isMinimized: () => window.minimized,
        restore: () => {
          window.calls.push("restore");
          window.minimized = false;
        },
        show: () => {
          window.calls.push("show");
          window.visible = true;
        },
        focus: () => {
          window.calls.push("focus");
        },
        sendAgent: (target) => sent.push(target),
      };
      windows.push(window);
      input.onCreated(id);
      return window;
    },
    windows: () => windows,
    focusedWindow: () => focused,
    agentRoute: (target) => `/agent/${target.id}`,
    deliverAgent: (_id, target) => target,
  });
  return {
    owner,
    launches,
    sent,
    windows,
    setFocused: (window: OwnedDesktopWindow<Target>) => {
      focused = window;
    },
    close: (id: number) => closeWindow(id),
  };
}

describe("desktop window owner", () => {
  it("restores only primary launches and routes pending projects per window", async () => {
    const h = harness();
    await h.owner.openPrimary({ pendingProjectPath: " /project/a " });
    await h.owner.openAdditional({ pendingProjectPath: "/project/b" });
    expect(h.launches).toEqual([
      { initialRoute: null, restoreWindowState: true },
      { initialRoute: null, restoreWindowState: false },
    ]);
    expect(h.owner.takePendingProject(1)).toBe("/project/a");
    expect(h.owner.takePendingProject(2)).toBe("/project/b");
  });

  it("focuses an existing window and delivers agent routing through its inbox", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.setFocused(h.windows[0]);
    await h.owner.openOrFocusAgent({ id: "agent-7" });
    expect(h.launches).toHaveLength(1);
    expect(h.sent).toEqual([{ id: "agent-7" }]);
  });

  it("opens workspace routes in additional windows without reusing a window or reopening a project", async () => {
    const h = harness();
    await h.owner.openPrimary();
    await h.owner.openAdditional({ initialRoute: "/h/remote/workspace/workspace-42" });
    await h.owner.openAdditional({ initialRoute: "/h/remote/workspace/workspace-42" });
    expect(h.launches).toEqual([
      { initialRoute: null, restoreWindowState: true },
      { initialRoute: "/h/remote/workspace/workspace-42", restoreWindowState: false },
      { initialRoute: "/h/remote/workspace/workspace-42", restoreWindowState: false },
    ]);
    expect(h.owner.takePendingProject(2)).toBeNull();
    expect(h.owner.takePendingProject(3)).toBeNull();
  });

  it("opens the primary window on activation when no window exists", async () => {
    const h = harness();
    await h.owner.restoreWhenActivated();
    expect(h.launches).toEqual([{ initialRoute: null, restoreWindowState: true }]);
  });

  it("shows and focuses a hidden last window on activation instead of opening another", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.windows[0].visible = false;
    await h.owner.restoreWhenActivated();
    expect(h.launches).toHaveLength(1);
    expect(h.windows[0].calls).toEqual(["show", "focus"]);
  });

  it("restores a minimized window on activation", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.windows[0].minimized = true;
    await h.owner.restoreWhenActivated();
    expect(h.launches).toHaveLength(1);
    expect(h.windows[0].calls).toEqual(["restore", "show", "focus"]);
  });

  it("leaves a visible window to the system on activation", async () => {
    const h = harness();
    await h.owner.openPrimary();
    await h.owner.restoreWhenActivated();
    expect(h.launches).toHaveLength(1);
    expect(h.windows[0].calls).toEqual([]);
  });

  it("brings a visible background window to the front when opened from the tray", async () => {
    const h = harness();
    await h.owner.openPrimary();
    await h.owner.openAdditional();
    h.windows[0].visible = false;
    await h.owner.focusOrOpen();
    expect(h.launches).toHaveLength(2);
    expect(h.windows[0].calls).toEqual([]);
    expect(h.windows[1].calls).toEqual(["show", "focus"]);
  });

  it("opens the primary window from the tray when no window exists", async () => {
    const h = harness();
    await h.owner.focusOrOpen();
    expect(h.launches).toEqual([{ initialRoute: null, restoreWindowState: true }]);
  });

  it("removes pending routing state when a window closes", async () => {
    const h = harness();
    await h.owner.openAdditional({ pendingProjectPath: "/project/a" });
    h.close(1);
    expect(h.owner.takePendingProject(1)).toBeNull();
  });
});
