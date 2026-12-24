/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { snapshot } from "./test-data";
import { useMcpServers } from "./use-mcp-servers";

const runtime = vi.hoisted(() => ({
  supported: true,
  client: null as unknown,
  alert: vi.fn(),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "mcpServerManagement" && runtime.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  isSharedResourceServerId: (serverId: string) => serverId.startsWith("shared:"),
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/utils/show-alert", () => ({ showAlert: runtime.alert }));

function fakeClient() {
  return {
    listMcpServers: vi.fn(async () => ({ requestId: "1", ...snapshot })),
    setMcpServerEnabled: vi.fn(async () => ({
      requestId: "2",
      providers: snapshot.providers,
      servers: [],
    })),
    removeMcpServer: vi.fn(async () => {
      throw new Error("config changed on disk");
    }),
    saveMcpServer: vi.fn(async () => ({ requestId: "3", ...snapshot })),
    getMcpServer: vi.fn(async () => ({
      name: "docs",
      provider: "claude",
      config: { type: "http" as const, url: "https://a", headers: { Authorization: null } },
    })),
  };
}

function setup(serverId = "host") {
  const cache = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={cache}>{children}</QueryClientProvider>
  );
  return { cache, ...renderHook(() => useMcpServers(serverId), { wrapper }) };
}

describe("useMcpServers", () => {
  let client: ReturnType<typeof fakeClient>;

  beforeEach(() => {
    client = fakeClient();
    runtime.client = client;
    runtime.supported = true;
    runtime.alert.mockClear();
  });
  afterEach(cleanup);

  it.each([
    ["an old or shared-scope host", "host", false],
    ["a shared resource", "shared:agent", true],
  ])("never calls %s", async (_case, serverId, supported) => {
    runtime.supported = supported;
    const { result } = setup(serverId);
    expect(result.current.available).toBe(false);
    await act(() => result.current.refresh());
    expect(client.listMcpServers).not.toHaveBeenCalled();
  });

  it("applies the snapshot a change returns", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.snapshot?.servers).toHaveLength(2));
    await act(() => result.current.setEnabled({ name: "files", provider: "codex", enabled: true }));
    expect(client.setMcpServerEnabled).toHaveBeenCalledWith({
      name: "files",
      provider: "codex",
      enabled: true,
    });
    await waitFor(() => expect(result.current.snapshot?.servers).toEqual([]));
    expect(client.listMcpServers).toHaveBeenCalledOnce();
  });

  it("reports a failed change and reads the host again", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.snapshot).not.toBeNull());
    await act(() => result.current.remove("docs"));
    expect(runtime.alert).toHaveBeenCalledWith(
      "Could not update MCP servers",
      "config changed on disk",
    );
    expect(client.listMcpServers).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(false);
  });

  it("starts no second change while one is pending", async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof client.saveMcpServer>>>();
    client.saveMcpServer.mockReturnValue(pending.promise);
    const { result } = setup();
    await waitFor(() => expect(result.current.snapshot).not.toBeNull());
    let first: Promise<string | null> | undefined;
    act(() => {
      first = result.current.save({
        name: "a",
        mode: "create",
        config: { type: "stdio", command: "a" },
        providers: ["claude"],
      });
    });
    expect(result.current.busy).toBe(true);
    await act(() => result.current.setEnabled({ name: "a", provider: "codex", enabled: true }));
    expect(client.setMcpServerEnabled).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ requestId: "3", ...snapshot });
      expect(await first).toBeNull();
    });
    expect(result.current.busy).toBe(false);
  });

  it("keeps definitions and submitted secrets out of the query and mutation caches", async () => {
    const { result, cache } = setup();
    await waitFor(() => expect(result.current.snapshot).not.toBeNull());
    await act(async () => {
      await result.current.getDefinition("docs");
      await result.current.save({
        name: "docs",
        mode: "update",
        source: "claude",
        config: { type: "http", url: "https://a", headers: { Authorization: "s3cret" } },
        providers: ["claude"],
      });
    });
    expect(cache.getQueryCache().getAll()).toHaveLength(1);
    expect(cache.getMutationCache().getAll()).toEqual([]);
    expect(JSON.stringify(cache.getQueryCache().getAll()[0]?.state.data)).not.toContain("s3cret");
  });
});
