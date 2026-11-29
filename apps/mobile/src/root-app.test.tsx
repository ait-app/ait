// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQueryClient } from "@tanstack/react-query";
import { queryClient } from "@/data/query-client";
import { RootApp, RootRouter } from "./root-app";

const h = vi.hoisted(() => {
  const ctx = Object.assign(() => ({}), {
    keys: () => [] as string[],
    resolve: () => "",
    id: "ctx",
  });
  // Metro supplies `require.context`, which expo-router's generated route context calls on import.
  const globals = globalThis as { require?: unknown };
  const previousRequire = globals.require;
  globals.require = Object.assign(
    (id: string) => {
      throw new Error(`Unexpected require("${id}")`);
    },
    { context: () => ctx },
  );
  return {
    ctx,
    restoreRequire: () => {
      globals.require = previousRequire;
    },
    roots: [] as { context: unknown; location: string | undefined }[],
    mounts: 0,
    failUrlRoute: false,
    seenClient: null as unknown,
  };
});

afterAll(() => h.restoreRequire());

vi.mock("expo-router/head", () => ({
  default: { Provider: ({ children }: { children: React.ReactNode }) => <>{children}</> },
}));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  return {
    ExpoRoot: ({ context, location }: { context: unknown; location?: string }) => {
      h.seenClient = useQueryClient();
      h.roots.push({ context, location });
      useEffect(() => {
        h.mounts += 1;
      }, []);
      // Models a route that cannot render: it fails wherever the URL itself points.
      if (h.failUrlRoute && location === undefined) {
        throw new Error("route exploded");
      }
      return <div data-testid="expo-root" data-location={location ?? ""} />;
    },
  };
});
vi.mock("@/i18n/provider", () => ({
  I18nProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/root-error-boundary", async () => {
  const { Component } = await import("react");
  class RootErrorBoundary extends Component<
    { children: React.ReactNode; onReload: () => void },
    { failed: boolean }
  > {
    state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    render() {
      return this.state.failed ? (
        <button type="button" onClick={this.props.onReload}>
          Reload
        </button>
      ) : (
        this.props.children
      );
    }
  }
  return { RootErrorBoundary };
});

beforeEach(() => {
  h.roots = [];
  h.mounts = 0;
  h.failUrlRoute = false;
  h.seenClient = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RootRouter", () => {
  it("mounts the router at the URL's own location with the app-wide query client", () => {
    const routes = h.ctx as unknown as React.ComponentProps<typeof RootRouter>["context"];
    const view = render(<RootRouter context={routes} />);
    expect(view.getByTestId("expo-root").dataset.location).toBe("");
    expect(h.roots.at(-1)).toEqual({ context: routes, location: undefined });
    expect(h.seenClient).toBe(queryClient);
  });

  it("recreates the router at a safe page after a render failure is reloaded", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.failUrlRoute = true;
    const routes = h.ctx as unknown as React.ComponentProps<typeof RootRouter>["context"];
    const view = render(<RootRouter context={routes} />);
    expect(view.queryByTestId("expo-root")).toBeNull();
    const mountsBeforeReload = h.mounts;
    act(() => {
      fireEvent.click(view.getByRole("button", { name: "Reload" }));
    });
    expect(view.getByTestId("expo-root").dataset.location).toBe("/open-project");
    expect(h.mounts).toBe(mountsBeforeReload + 1);
  });

  it("serves the app's own route tree from RootApp", () => {
    render(<RootApp />);
    expect(h.roots.at(-1)?.context).toBe(h.ctx);
  });
});
