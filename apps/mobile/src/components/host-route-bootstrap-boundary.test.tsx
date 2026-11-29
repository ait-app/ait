// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRouteBootstrapBoundary } from "./host-route-bootstrap-boundary";

const boot = vi.hoisted(() => ({
  state: { startupBlocker: { kind: "none" as string } },
  registryStatus: "ready" as string,
}));

vi.mock("@/app/_layout", () => ({ useHostRuntimeBootstrapState: () => boot.state }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRegistryStatus: () => boot.registryStatus }));
vi.mock("@/screens/startup-splash-screen", () => ({
  StartupSplashScreen: ({ bootstrapState }: { bootstrapState: typeof boot.state }) => (
    <div data-testid="splash" data-blocker={bootstrapState.startupBlocker.kind} />
  ),
}));

const routeScreen = <span data-testid="route-screen">workspace</span>;

beforeEach(() => {
  vi.stubGlobal("React", React);
  boot.state = { startupBlocker: { kind: "none" } };
  boot.registryStatus = "ready";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("HostRouteBootstrapBoundary", () => {
  it("renders the route once startup is unblocked and the host registry has loaded", () => {
    render(<HostRouteBootstrapBoundary>{routeScreen}</HostRouteBootstrapBoundary>);
    expect(screen.getByTestId("route-screen")).toBeTruthy();
    expect(screen.queryByTestId("splash")).toBeNull();
  });

  it("holds the route behind the splash while the host registry is still loading", () => {
    boot.registryStatus = "loading";
    render(<HostRouteBootstrapBoundary>{routeScreen}</HostRouteBootstrapBoundary>);
    expect(screen.queryByTestId("route-screen")).toBeNull();
    expect(screen.getByTestId("splash").getAttribute("data-blocker")).toBe("none");
  });

  it("shows the splash with the startup blocker it has to explain", () => {
    boot.state = { startupBlocker: { kind: "daemon-starting" } };
    render(<HostRouteBootstrapBoundary>{routeScreen}</HostRouteBootstrapBoundary>);
    expect(screen.queryByTestId("route-screen")).toBeNull();
    expect(screen.getByTestId("splash").getAttribute("data-blocker")).toBe("daemon-starting");
  });
});
