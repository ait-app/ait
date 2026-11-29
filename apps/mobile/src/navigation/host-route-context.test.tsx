// @vitest-environment jsdom
import React from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { HostRouteProvider, useHostRouteServerId } from "./host-route-context";

afterEach(cleanup);

it("has no server id outside a host route", () => {
  expect(renderHook(() => useHostRouteServerId()).result.current).toBeNull();
});

it("exposes the nearest host route's server id", () => {
  const { result } = renderHook(() => useHostRouteServerId(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <HostRouteProvider serverId="outer">
        <HostRouteProvider serverId="inner">{children}</HostRouteProvider>
      </HostRouteProvider>
    ),
  });
  expect(result.current).toBe("inner");
});
