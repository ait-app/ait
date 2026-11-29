/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBrowserStore, type BrowserRecord } from "@/desktop/browser/store";
import type { PanelDescriptor } from "@/panels/panel-registry";

const mocks = vi.hoisted(() => ({
  target: { kind: "browser", browserId: "browser-1" } as { kind: string; browserId?: string },
  focusPane: vi.fn(),
  paneProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/desktop/browser/pane", () => ({
  BrowserPane: (props: Record<string, unknown>) => {
    mocks.paneProps.push(props);
    return <div data-testid="browser-pane" />;
  },
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({ serverId: "srv-1", workspaceId: "ws-1", target: mocks.target }),
  usePaneFocus: () => ({ focusPane: mocks.focusPane, isInteractive: true }),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceDirectory: (serverId: string, workspaceId: string) =>
    `/repos/${serverId}/${workspaceId}`,
}));

import { browserPanelRegistration } from "./panel";

function seedBrowser(patch: Partial<BrowserRecord>): void {
  useBrowserStore.setState({
    browsersById: {
      "browser-1": {
        browserId: "browser-1",
        url: "https://docs.example.test/guide",
        title: "",
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null,
        lastError: null,
        viewport: { mode: "responsive" },
        createdAt: 1,
        ...patch,
      },
    },
  });
}

function describeTab(): PanelDescriptor {
  return renderHook(() =>
    browserPanelRegistration.useDescriptor(
      { kind: "browser", browserId: "browser-1" },
      { serverId: "srv-1", workspaceId: "ws-1", tabId: "tab-1" },
    ),
  ).result.current;
}

beforeEach(() => {
  mocks.target = { kind: "browser", browserId: "browser-1" };
  mocks.paneProps.length = 0;
});

afterEach(() => {
  cleanup();
  useBrowserStore.setState({ browsersById: {} });
  vi.restoreAllMocks();
});

describe("browser panel tab", () => {
  it("labels the tab with the page title and marks a loading page as running", () => {
    seedBrowser({ title: "  Getting started  ", isLoading: true });

    expect(describeTab()).toMatchObject({
      label: "Getting started",
      subtitle: "https://docs.example.test/guide",
      tooltip: "https://docs.example.test/guide",
      titleState: "ready",
      statusBucket: "running",
    });
  });

  it("falls back to the host name, then to the raw URL, when the page has no title", () => {
    seedBrowser({});
    expect(describeTab()).toMatchObject({ label: "docs.example.test", statusBucket: null });

    seedBrowser({ url: "not a url" });
    expect(describeTab().label).toBe("not a url");

    seedBrowser({ url: "about:blank" });
    expect(describeTab().label).toBe("about:blank");
  });

  it("describes a browser that is not in the store with the default page", () => {
    expect(describeTab()).toMatchObject({
      label: "ait-app.com",
      subtitle: "https://ait-app.com",
    });
  });

  it("uses the page favicon as the tab icon and a globe without one", () => {
    seedBrowser({ faviconUrl: "https://docs.example.test/favicon.ico" });
    const WithFavicon = describeTab().icon;
    const { container } = render(<WithFavicon size={14} color="#000" />);
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("https://docs.example.test/favicon.ico");

    seedBrowser({ faviconUrl: null });
    const WithoutFavicon = describeTab().icon;
    const fallback = render(<WithoutFavicon size={14} color="#000" />);
    expect(fallback.container.querySelector("img")).toBeNull();
  });
});

describe("browser panel", () => {
  it("mounts the browser pane for the tab's browser in the workspace directory", () => {
    const Panel = browserPanelRegistration.component;

    render(<Panel />);

    expect(screen.getByTestId("browser-pane")).toBeTruthy();
    expect(mocks.paneProps.at(-1)).toEqual({
      browserId: "browser-1",
      serverId: "srv-1",
      workspaceId: "ws-1",
      cwd: "/repos/srv-1/ws-1",
      isInteractive: true,
      onFocusPane: mocks.focusPane,
    });
  });

  it("refuses to render for a tab that is not a browser", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.target = { kind: "terminal" };
    const Panel = browserPanelRegistration.component;

    expect(() => render(<Panel />)).toThrow("BrowserPanel requires browser target");
  });
});
