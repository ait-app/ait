import { afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { createProjectIconTarget } from "./icon-target";
import { ProjectIconCache, type ProjectIconCacheStorage } from "./icon-cache";

class MemoryStorage implements ProjectIconCacheStorage {
  readonly values = new Map<string, string>();
  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
}

const target = createProjectIconTarget({
  projectViewKey: "project-view",
  placement: {
    serverId: "host-a",
    projectId: "project-a",
    iconWorkingDir: "/project-a",
    iconRevision: "revision-a",
  },
});
if (!target) throw new Error("Expected project icon target");
const icon = { data: "aWNvbg==", mimeType: "image/png" };

function clientWith(iconResult: typeof icon | null) {
  return {
    getProjectIcon: async () => ({ requestId: "icon", icon: iconResult }),
  } as unknown as DaemonClient;
}

describe("ProjectIconCache", () => {
  it("uses the shared target revision in its query key", () => {
    const cache = new ProjectIconCache(new MemoryStorage());

    expect(cache.query(target, true, () => null, false).queryKey).toEqual([
      "projectIcon",
      "host-a",
      "project-a",
      "revision-a",
    ]);
  });

  it("resolves, persists, and hydrates an icon before a host connects", async () => {
    const storage = new MemoryStorage();
    const writer = new ProjectIconCache(storage);
    writer.setHosts([target.serverId]);
    await writer.query(target, true, () => clientWith(icon), true).queryFn();
    await writer.flush();

    const reader = new ProjectIconCache(storage);
    reader.setHosts([target.serverId]);
    await reader.restore();

    expect(reader.query(target, true, () => null, false).initialData).toEqual(icon);
  });

  it("persists an explicit no-icon result", async () => {
    const storage = new MemoryStorage();
    const writer = new ProjectIconCache(storage);
    writer.setHosts([target.serverId]);
    await writer.query(target, true, () => clientWith(null), true).queryFn();
    await writer.flush();

    const reader = new ProjectIconCache(storage);
    reader.setHosts([target.serverId]);
    await reader.restore();
    expect(reader.query(target, true, () => null, false)).toHaveProperty("initialData", null);
  });

  it("misses only the project whose revision changed", async () => {
    const cache = new ProjectIconCache(new MemoryStorage());
    const other = { ...target, projectId: "project-b" };
    await cache.query(target, true, () => clientWith(icon), true).queryFn();
    await cache.query(other, true, () => clientWith(null), true).queryFn();

    expect(
      cache.query({ ...target, iconRevision: "revision-b" }, true, () => null, false),
    ).not.toHaveProperty("initialData");
    expect(cache.query(other, true, () => null, false)).toHaveProperty("initialData", null);
  });
});

const STORAGE_KEY = "@paseo:project-icon-cache";

function stored(entries: unknown[], version: unknown = 1): string {
  return JSON.stringify({ version, entries });
}

function storedEntries(storage: MemoryStorage): unknown[] {
  return (
    (JSON.parse(storage.values.get(STORAGE_KEY) ?? "{}") as { entries?: unknown[] }).entries ?? []
  );
}

const entry = {
  serverId: "host-a",
  projectId: "project-a",
  revision: "revision-a",
  icon,
};

describe("ProjectIconCache restore", () => {
  it("keeps valid entries for active hosts and drops malformed ones", async () => {
    const storage = new MemoryStorage();
    storage.values.set(
      STORAGE_KEY,
      stored([
        null,
        "not an entry",
        { ...entry, revision: 3 },
        { ...entry, projectId: "no-icon", icon: undefined },
        { ...entry, projectId: "bad-icon", icon: { data: 1, mimeType: "image/png" } },
        { ...entry, serverId: "host-gone" },
        entry,
      ]),
    );
    const cache = new ProjectIconCache(storage);
    cache.setHosts(["host-a"]);
    await cache.restore();

    expect(cache.query(target, true, () => null, false).initialData).toEqual(icon);
    for (const projectId of ["no-icon", "bad-icon"]) {
      expect(cache.query({ ...target, projectId }, true, () => null, false)).not.toHaveProperty(
        "initialData",
      );
    }
  });

  it("treats unreadable, corrupt, and other-version caches as empty", async () => {
    const unreadable = new ProjectIconCache({
      getItem: async () => {
        throw new Error("storage unavailable");
      },
      setItem: async () => undefined,
    });
    await expect(unreadable.restore()).resolves.toBeUndefined();

    for (const raw of ["{not json", stored([entry], 2), JSON.stringify({ version: 1 })]) {
      const storage = new MemoryStorage();
      storage.values.set(STORAGE_KEY, raw);
      const cache = new ProjectIconCache(storage);
      cache.setHosts(["host-a"]);
      await cache.restore();
      expect(cache.query(target, true, () => null, false)).not.toHaveProperty("initialData");
    }
  });
});

describe("ProjectIconCache persistence", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("persists shortly after a write and forgets hosts that went away", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const cache = new ProjectIconCache(storage);
    cache.setHosts(["host-a"]);
    await cache.query(target, true, () => clientWith(icon), true).queryFn();
    expect(storage.values.has(STORAGE_KEY)).toBe(false);

    await vi.advanceTimersByTimeAsync(250); // virtual time
    expect(storedEntries(storage)).toEqual([entry]);

    cache.setHosts(["host-b"]);
    await vi.advanceTimersByTimeAsync(250); // virtual time
    expect(storedEntries(storage)).toEqual([]);
  });

  it("moves cached icons to a host's new server id", async () => {
    const storage = new MemoryStorage();
    const cache = new ProjectIconCache(storage);
    cache.setHosts(["host-a"]);
    await cache.query(target, true, () => clientWith(icon), true).queryFn();
    await cache
      .query({ ...target, serverId: "host-c" }, true, () => clientWith(null), true)
      .queryFn();

    cache.reconcileServerId("host-a", "host-renamed");
    await cache.flush();

    expect(
      cache.query({ ...target, serverId: "host-renamed" }, true, () => null, false).initialData,
    ).toEqual(icon);
    expect(cache.query(target, true, () => null, false)).not.toHaveProperty("initialData");

    const reader = new ProjectIconCache(storage);
    reader.setHosts(["host-renamed"]);
    await reader.restore();
    expect(
      reader.query({ ...target, serverId: "host-renamed" }, true, () => null, false).initialData,
    ).toEqual(icon);
  });

  it("evicts the least recently written icon beyond the cache limit", async () => {
    const cache = new ProjectIconCache(new MemoryStorage());
    for (let index = 0; index <= 512; index += 1) {
      await cache
        .query({ ...target, projectId: `project-${index}` }, true, () => clientWith(icon), true)
        .queryFn();
    }

    expect(
      cache.query({ ...target, projectId: "project-0" }, true, () => null, false),
    ).not.toHaveProperty("initialData");
    expect(
      cache.query({ ...target, projectId: "project-512" }, true, () => null, false).initialData,
    ).toEqual(icon);
    await cache.flush();
  });

  it("survives a failed write and still writes the next snapshot", async () => {
    const values: string[] = [];
    let fail = true;
    const cache = new ProjectIconCache({
      getItem: async () => null,
      setItem: async (_key, value) => {
        if (fail) throw new Error("quota exceeded");
        values.push(value);
      },
    });

    await expect(cache.flush()).resolves.toBeUndefined();
    fail = false;
    await cache.flush();
    expect(values).toEqual([stored([])]);
  });
});

describe("ProjectIconCache lookups", () => {
  it("waits for host capabilities before asking for an icon", async () => {
    const cache = new ProjectIconCache(new MemoryStorage());
    const query = cache.query(target, null, () => clientWith(icon), true);

    expect(query.queryKey).toEqual(["projectIcon", "host-a", "pending", "project-a"]);
    expect(query.enabled).toBe(false);
    expect(await query.queryFn()).toBeNull();
  });

  it("asks legacy hosts by directory and keeps revision-less results in memory only", async () => {
    const storage = new MemoryStorage();
    const cache = new ProjectIconCache(storage);
    const requestProjectIcon = vi.fn(async () => ({ requestId: "icon", icon }));
    const legacyTarget = { ...target, iconRevision: undefined };
    const query = cache.query(
      legacyTarget,
      false,
      () => ({ requestProjectIcon }) as unknown as DaemonClient,
      true,
    );

    expect(query.queryKey).toEqual(["projectIcon", "host-a", "legacy", "/project-a"]);
    expect(await query.queryFn()).toEqual(icon);
    expect(requestProjectIcon).toHaveBeenCalledWith("/project-a");
    await cache.flush();
    expect(storedEntries(storage)).toEqual([]);
  });

  it("returns nothing without a client and throws the host's error", async () => {
    const cache = new ProjectIconCache(new MemoryStorage());
    expect(await cache.query(target, true, () => null, true).queryFn()).toBeNull();

    const failing = {
      getProjectIcon: async () => ({ requestId: "icon", icon: null, error: "not found" }),
    } as unknown as DaemonClient;
    await expect(cache.query(target, true, () => failing, true).queryFn()).rejects.toThrow(
      "not found",
    );
  });
});
