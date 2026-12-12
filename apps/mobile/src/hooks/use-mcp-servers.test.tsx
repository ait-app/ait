/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mcpServersQueryKey, useMcpServers } from "./use-mcp-servers";

const host = vi.hoisted(() => ({ connected: true, manageMcpServers: vi.fn() }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: (id: string) => id !== "old" }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => host,
  useHostRuntimeIsConnected: () => host.connected,
  isSharedResourceServerId: (id: string) => id.startsWith("shared:"),
}));

function mount(serverId: string) {
  const client = new QueryClient();
  const view = renderHook(useMcpServers, {
    initialProps: serverId,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...view, client };
}

beforeEach(() => {
  host.connected = true;
  host.manageMcpServers.mockReset().mockResolvedValue({ servers: [] });
});
afterEach(cleanup);

it("never requests an inventory as a guest, while disconnected or on old daemons", async () => {
  const view = mount("shared:guest");
  expect(view.result.current.isEnabled).toBe(false);
  view.rerender("old");
  host.connected = false;
  view.rerender("host");
  expect(host.manageMcpServers).not.toHaveBeenCalled();
  host.connected = true;
  view.rerender("host");
  await waitFor(() => expect(view.result.current.data).toEqual({ servers: [] }));
  expect(host.manageMcpServers).toHaveBeenCalledExactlyOnceWith({ action: "list" });
});

it("keeps the settings inventory separate for each Host and avoids retrying failed reads", async () => {
  const view = mount("one");
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  expect(view.client.getQueryData(mcpServersQueryKey("one"))).toEqual({ servers: [] });
  host.manageMcpServers.mockRejectedValueOnce(new Error("unsupported"));
  view.rerender("two");
  await waitFor(() => expect(view.result.current.isError).toBe(true));
  expect(view.result.current.data).toBeUndefined();
  expect(host.manageMcpServers).toHaveBeenCalledTimes(2);
});
