/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUSED_PANE_PLACEMENT, openTabInLayoutFocused } from "@/stores/workspace-layout-actions";
import { createDefaultLayout, type WorkspaceLayout } from "@/stores/workspace-layout-store";

// The shared helper caches a positive answer for the whole process.
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => Boolean(window.paseoDesktop),
}));

import { useDesktopBrowserNewTabRequests } from ".";

function layoutWithBrowser(browserId: string): WorkspaceLayout {
  return openTabInLayoutFocused({
    layout: createDefaultLayout(),
    target: { kind: "browser", browserId },
    now: 1,
    placement: FOCUSED_PANE_PLACEMENT,
    explorerSidebarPaneId: null,
  })!.layout;
}

let handlers: EventHandler[];
type EventHandler = (payload: unknown) => void;

let dispose: ReturnType<typeof vi.fn<() => void>>;
let on: ReturnType<
  typeof vi.fn<(event: string, handler: EventHandler) => Promise<() => void> | (() => void)>
>;

function installDesktop(mode: "sync" | "async" = "sync"): void {
  handlers = [];
  dispose = vi.fn<() => void>();
  on = vi.fn((_event: string, handler: EventHandler) => {
    handlers.push(handler);
    return mode === "sync" ? dispose : Promise.resolve(dispose);
  });
  window.paseoDesktop = { events: { on } };
}

beforeEach(() => installDesktop());

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
});

describe("useDesktopBrowserNewTabRequests", () => {
  it("opens links that a browser tab of this workspace asked to open in a new tab", () => {
    const openUrl = vi.fn();
    renderHook(() =>
      useDesktopBrowserNewTabRequests({
        enabled: true,
        workspaceLayout: layoutWithBrowser("browser-1"),
        openUrl,
      }),
    );
    expect(on).toHaveBeenCalledWith("browser-new-tab-request", expect.any(Function));

    handlers[0]?.({ sourceBrowserId: "browser-1", url: "https://example.com/target" });
    handlers[0]?.({ sourceBrowserId: "browser-2", url: "https://example.com/other-workspace" });
    handlers[0]?.({ sourceBrowserId: "browser-1", url: "javascript:alert(1)" });
    handlers[0]?.({ sourceBrowserId: "  ", url: "https://example.com/" });
    handlers[0]?.({ sourceBrowserId: "browser-1", url: "not a url" });
    handlers[0]?.("https://example.com/");

    expect(openUrl.mock.calls).toEqual([["https://example.com/target"]]);
  });

  it("uses the latest layout and opener without re-subscribing", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = renderHook(
      (props: { workspaceLayout: WorkspaceLayout | null; openUrl: (url: string) => void }) =>
        useDesktopBrowserNewTabRequests({ enabled: true, ...props }),
      { initialProps: { workspaceLayout: null as WorkspaceLayout | null, openUrl: first } },
    );
    handlers[0]?.({ sourceBrowserId: "browser-1", url: "about:blank" });
    expect(first).not.toHaveBeenCalled();

    view.rerender({ workspaceLayout: layoutWithBrowser("browser-1"), openUrl: second });
    handlers[0]?.({ sourceBrowserId: "browser-1", url: "about:blank" });

    expect(on).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("about:blank");
  });

  it("subscribes only while enabled and unsubscribes when disabled", () => {
    const view = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useDesktopBrowserNewTabRequests({ enabled, workspaceLayout: null, openUrl: vi.fn() }),
      { initialProps: { enabled: false } },
    );
    expect(on).not.toHaveBeenCalled();

    view.rerender({ enabled: true });
    expect(on).toHaveBeenCalledTimes(1);

    view.rerender({ enabled: false });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("releases a subscription the bridge returns asynchronously", async () => {
    installDesktop("async");
    const view = renderHook(() =>
      useDesktopBrowserNewTabRequests({ enabled: true, workspaceLayout: null, openUrl: vi.fn() }),
    );

    view.unmount();

    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it("does nothing in a plain browser", () => {
    delete window.paseoDesktop;

    const view = renderHook(() =>
      useDesktopBrowserNewTabRequests({ enabled: true, workspaceLayout: null, openUrl: vi.fn() }),
    );

    expect(on).not.toHaveBeenCalled();
    expect(() => view.unmount()).not.toThrow();
  });
});
