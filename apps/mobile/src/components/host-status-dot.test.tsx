// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostStatusDot } from "./host-status-dot";

const runtime = vi.hoisted(() => ({
  statusByServer: {} as Record<string, string>,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeConnectionStatus: (serverId: string) => runtime.statusByServer[serverId],
}));

function dotColor(serverId: string) {
  const view = render(<HostStatusDot serverId={serverId} />);
  const color = (view.container.firstElementChild as HTMLElement).style.backgroundColor;
  view.unmount();
  return color;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  runtime.statusByServer = {
    online: "online",
    connecting: "connecting",
    offline: "offline",
    failed: "error",
    idle: "idle",
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("HostStatusDot", () => {
  it("uses a distinct colour for an online, a connecting and an unreachable host", () => {
    const colors = [dotColor("online"), dotColor("connecting"), dotColor("offline")];
    expect(colors.every((color) => color !== "")).toBe(true);
    expect(new Set(colors).size).toBe(3);
  });

  it("shows every other connection state the same way as an offline host", () => {
    const offline = dotColor("offline");
    expect(dotColor("failed")).toBe(offline);
    expect(dotColor("idle")).toBe(offline);
  });
});
