/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDownloadStore } from "@/stores/download-store";
import { useFileDownload } from "./use-file-download";

const env = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  activeConnectionId: "conn-1" as string | null,
  explorerScopes: [] as unknown[],
  requestFileDownloadToken: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => env.hosts,
  getHostRuntimeStore: () => ({
    getSnapshot: (serverId: string) =>
      serverId === "server-a" ? { activeConnectionId: env.activeConnectionId } : null,
  }),
}));
vi.mock("@/hooks/use-file-explorer-actions", () => ({
  useFileExplorerActions: (scope: unknown) => {
    env.explorerScopes.push(scope);
    return { requestFileDownloadToken: env.requestFileDownloadToken };
  },
}));

const startDownload = vi.fn();
const originalStartDownload = useDownloadStore.getState().startDownload;

beforeEach(() => {
  env.hosts = [
    { serverId: "server-b", label: "Other" },
    { serverId: "server-a", label: "Mine" },
  ];
  env.activeConnectionId = "conn-1";
  env.explorerScopes.length = 0;
  env.requestFileDownloadToken.mockReset();
  startDownload.mockReset();
  startDownload.mockResolvedValue(undefined);
  useDownloadStore.setState({ startDownload });
});

afterEach(() => {
  cleanup();
  useDownloadStore.setState({ startDownload: originalStartDownload });
});

describe("useFileDownload", () => {
  it("starts a download scoped to the workspace through the host's token endpoint", async () => {
    const token = { token: "tok", fileName: "a.txt", mimeType: "text/plain", error: null };
    env.requestFileDownloadToken.mockResolvedValue(token);
    const { result } = renderHook(() =>
      useFileDownload({ serverId: "server-a", workspaceId: " ws-1 ", workspaceRoot: " /repo " }),
    );

    result.current({ fileName: "a.txt", path: "docs/a.txt" });

    expect(env.explorerScopes[0]).toEqual({
      serverId: "server-a",
      workspaceId: " ws-1 ",
      workspaceRoot: "/repo",
    });
    expect(startDownload).toHaveBeenCalledOnce();
    const request = startDownload.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      serverId: "server-a",
      scopeId: "ws-1",
      fileName: "a.txt",
      path: "docs/a.txt",
      daemonProfile: { serverId: "server-a", label: "Mine" },
      activeConnectionId: "conn-1",
    });
    await expect(request.requestFileDownloadToken("docs/a.txt")).resolves.toBe(token);
    expect(env.requestFileDownloadToken).toHaveBeenCalledExactlyOnceWith("docs/a.txt");
  });

  it("scopes by the workspace root when there is no workspace id", () => {
    const { result } = renderHook(() =>
      useFileDownload({ serverId: "server-unknown", workspaceId: null, workspaceRoot: " /repo " }),
    );

    result.current({ fileName: "a.txt", path: "a.txt" });

    expect(startDownload.mock.calls[0]?.[0]).toMatchObject({
      scopeId: "/repo",
      daemonProfile: undefined,
      activeConnectionId: undefined,
    });
  });

  it("does nothing when the workspace cannot be identified", () => {
    const { result } = renderHook(() =>
      useFileDownload({ serverId: "server-a", workspaceId: "  ", workspaceRoot: "  " }),
    );

    result.current({ fileName: "a.txt", path: "a.txt" });

    expect(startDownload).not.toHaveBeenCalled();
  });
});
