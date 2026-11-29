import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/data/query-client";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import { prefetchProvidersSnapshot } from "./use-providers-snapshot";

const data = vi.hoisted(() => ({ fetchProvidersSnapshot: vi.fn() }));

vi.mock("@/data/providers-snapshot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/data/providers-snapshot")>()),
  fetchProvidersSnapshot: data.fetchProvidersSnapshot,
}));

const SERVER_ID = "server-1";
const client = {} as DaemonClient;
const snapshot = { entries: [{ provider: "codex", status: "ready", enabled: true }] };

beforeEach(() => {
  queryClient.clear();
  data.fetchProvidersSnapshot.mockReset();
  data.fetchProvidersSnapshot.mockResolvedValue(snapshot);
});

describe("prefetchProvidersSnapshot", () => {
  it("warms the shared cache for a workspace before any picker opens", async () => {
    prefetchProvidersSnapshot(SERVER_ID, client, { cwd: " /repo-a " });

    const key = providersSnapshotQueryKey(SERVER_ID, "/repo-a");
    await vi.waitFor(() => expect(queryClient.getQueryData(key)).toBe(snapshot));
    expect(data.fetchProvidersSnapshot).toHaveBeenCalledExactlyOnceWith({
      client,
      serverId: SERVER_ID,
      cwd: "/repo-a",
      queryClient,
      signal: expect.any(AbortSignal),
    });
  });

  it("uses the home scope without a working directory and does not refetch a warm entry", async () => {
    prefetchProvidersSnapshot(SERVER_ID, client);
    const key = providersSnapshotQueryKey(SERVER_ID);
    await vi.waitFor(() => expect(queryClient.getQueryData(key)).toBe(snapshot));
    expect(data.fetchProvidersSnapshot.mock.calls[0]?.[0]).toMatchObject({ cwd: null });

    prefetchProvidersSnapshot(SERVER_ID, client, { cwd: "   " });
    await Promise.resolve();

    expect(data.fetchProvidersSnapshot).toHaveBeenCalledOnce();
  });
});
