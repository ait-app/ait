// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceRenameHost } from "./workspace-rename-host";

interface Workspace {
  id: string;
  name: string;
  title?: string | null;
}
interface Handler {
  handlerId: string;
  actions: readonly string[];
  enabled: boolean;
  handle: () => boolean;
}

const app = vi.hoisted(() => ({
  selection: null as { serverId: string; workspaceId: string } | null,
  workspaces: {} as Record<string, Workspace>,
  handler: null as Handler | null,
}));

vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => app.selection,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: <T,>(
    serverId: string | null,
    workspaceId: string | null,
    project: (workspace: Workspace) => T,
  ) => {
    const workspace = serverId && workspaceId ? app.workspaces[`${serverId}:${workspaceId}`] : null;
    return workspace ? project(workspace) : null;
  },
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (handler: Handler) => {
    app.handler = handler;
  },
}));
vi.mock("@/components/workspace-rename-modal", () => ({
  WorkspaceRenameModal: (props: {
    visible: boolean;
    workspace: { serverId: string; workspaceId: string; name: string; title: string | null };
    onClose: () => void;
    testID: string;
  }) =>
    props.visible ? (
      <div data-testid={props.testID} data-workspace={JSON.stringify(props.workspace)}>
        <button onClick={props.onClose}>close</button>
      </div>
    ) : null,
}));

let frames: FrameRequestCallback[] = [];
let cancelled: number[] = [];
function nextFrame() {
  act(() => {
    for (const callback of frames.splice(0)) callback(0);
  });
}
function dialog() {
  return screen.queryByTestId("workspace-rename-modal-global");
}
/** The rename shortcut or command-center entry, as the keyboard dispatcher delivers it. */
function trigger(): boolean {
  let handled = false;
  act(() => {
    handled = app.handler?.handle() ?? false;
  });
  return handled;
}

beforeEach(() => {
  frames = [];
  cancelled = [];
  app.selection = { serverId: "host", workspaceId: "route-ws" };
  app.workspaces = {
    "host:route-ws": { id: "descriptor-ws", name: "fix-login", title: "Fix login" },
  };
  app.handler = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    cancelled.push(handle);
    frames[handle - 1] = () => {};
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WorkspaceRenameHost", () => {
  it("opens the rename dialog for the active workspace one frame after the action", () => {
    render(<WorkspaceRenameHost />);
    expect(app.handler).toMatchObject({
      handlerId: "workspace-rename-global",
      actions: ["workspace.rename"],
      enabled: true,
    });

    expect(trigger()).toBe(true);
    // The command center is still unmounting in this frame.
    expect(dialog()).toBeNull();
    nextFrame();
    // The descriptor id is what a rename is addressed to, not the opaque route id.
    expect(JSON.parse(dialog()?.getAttribute("data-workspace") ?? "null")).toEqual({
      serverId: "host",
      workspaceId: "descriptor-ws",
      name: "fix-login",
      title: "Fix login",
    });

    fireEvent.click(screen.getByText("close"));
    expect(dialog()).toBeNull();
  });

  it("passes on a workspace that has no title of its own", () => {
    app.workspaces = { "host:route-ws": { id: "descriptor-ws", name: "fix-login" } };
    render(<WorkspaceRenameHost />);
    trigger();
    nextFrame();
    expect(JSON.parse(dialog()?.getAttribute("data-workspace") ?? "null").title).toBeNull();
  });

  it("does nothing when no workspace is active", () => {
    app.selection = null;
    const view = render(<WorkspaceRenameHost />);
    expect(app.handler?.enabled).toBe(false);
    expect(trigger()).toBe(false);
    expect(frames).toHaveLength(0);
    expect(view.container.childElementCount).toBe(0);
  });

  it("does nothing while the active workspace is not loaded yet", () => {
    app.workspaces = {};
    render(<WorkspaceRenameHost />);
    expect(app.handler?.enabled).toBe(false);
    expect(trigger()).toBe(false);
  });

  it("opens once when the action fires twice before the frame", () => {
    render(<WorkspaceRenameHost />);
    trigger();
    trigger();
    expect(cancelled).toEqual([1]);
    nextFrame();
    expect(dialog()).not.toBeNull();
  });

  it("closes, and drops a pending open, when the user navigates to another workspace", () => {
    app.workspaces["host:other"] = { id: "other-descriptor", name: "other" };
    const view = render(<WorkspaceRenameHost />);
    trigger();
    nextFrame();
    expect(dialog()).not.toBeNull();

    app.selection = { serverId: "host", workspaceId: "other" };
    view.rerender(<WorkspaceRenameHost />);
    expect(dialog()).toBeNull();

    trigger();
    app.selection = { serverId: "host", workspaceId: "route-ws" };
    view.rerender(<WorkspaceRenameHost />);
    nextFrame();
    // The dialog asked for on the other workspace must not appear over this one.
    expect(dialog()).toBeNull();
  });

  it("cancels a pending open when it unmounts", () => {
    const view = render(<WorkspaceRenameHost />);
    trigger();
    view.unmount();
    expect(cancelled).toContain(1);
  });
});
