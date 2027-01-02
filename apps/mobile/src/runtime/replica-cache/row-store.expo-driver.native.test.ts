import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReplicaRowStore, type ReplicaRow } from "./row-store.native";

const sqlite = vi.hoisted(() => ({
  writes: 0,
  opened: [] as string[],
  databases: new Map<string, unknown>(),
  failingRun: null as ((sql: string) => boolean) | null,
}));

// expo-sqlite needs the native runtime. This double keeps its async API and backs it with a
// real in-memory SQLite database, so the adapter's SQL, binding and transactions really run.
vi.mock("expo-sqlite", async () => {
  const { DatabaseSync: NodeDatabase } = await import("node:sqlite");
  function wrap(database: DatabaseSync): Record<string, unknown> {
    return {
      execAsync: async (sql: string) => {
        database.exec(sql);
      },
      runAsync: async (sql: string, params: SQLInputValue[]) => {
        sqlite.writes++;
        if (sqlite.failingRun?.(sql)) throw new Error("disk I/O error");
        database.prepare(sql).run(...params);
      },
      getAllAsync: async (sql: string, params: SQLInputValue[]) =>
        database.prepare(sql).all(...params),
      withExclusiveTransactionAsync: async (
        task: (transaction: Record<string, unknown>) => Promise<void>,
      ) => {
        database.exec("BEGIN EXCLUSIVE");
        try {
          await task(wrap(database));
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      },
    };
  }
  return {
    openDatabaseAsync: async (name: string) => {
      sqlite.opened.push(name);
      const database =
        (sqlite.databases.get(name) as DatabaseSync | undefined) ?? new NodeDatabase(":memory:");
      sqlite.databases.set(name, database);
      return wrap(database);
    },
  };
});

function row(serverId: string, kind: ReplicaRow["kind"], id: string, payload: string): ReplicaRow {
  return { serverId, kind, id, payload };
}

async function openStore() {
  const store = createReplicaRowStore();
  await store.open();
  return store;
}

describe("native replica row store on expo-sqlite", () => {
  beforeEach(() => {
    sqlite.opened = [];
    sqlite.databases.clear();
    sqlite.failingRun = null;
  });

  it("keeps rows in the app's replica database across store instances", async () => {
    const store = await openStore();
    await store.apply({
      upserts: [
        row("server-a", "agent", "agent-1", '{"status":"running"}'),
        row("server-a", "workspace", "ws-1", "{}"),
        row("server-b", "agent", "agent-9", "{}"),
      ],
      deletes: [],
    });

    // A relaunched app opens the same database file.
    const relaunched = await openStore();

    expect(new Set(sqlite.opened)).toEqual(new Set(["paseo-replica-row-store.db"]));
    expect(await relaunched.read("server-a", ["agent"])).toEqual([
      row("server-a", "agent", "agent-1", '{"status":"running"}'),
    ]);
    expect((await relaunched.readAll()).map((host) => [host.serverId, host.rows.length])).toEqual([
      ["server-a", 2],
      ["server-b", 1],
    ]);
  });

  it("batches large directory commits and rolls back earlier batches on failure", async () => {
    const store = await openStore();
    const rows = Array.from({ length: 618 }, (_, i) => row("a", "agent", String(i), "{}"));
    sqlite.writes = 0;
    await store.apply({ upserts: rows, deletes: [] });
    expect(sqlite.writes).toBe(7);
    expect(await store.read("a", ["agent"])).toHaveLength(rows.length);
    sqlite.writes = 0;
    sqlite.failingRun = () => sqlite.writes === 3;
    await expect(store.apply({ deletes: rows, upserts: [] })).rejects.toThrow("disk I/O error");
    expect(await store.read("a", ["agent"])).toHaveLength(rows.length);
    sqlite.failingRun = null;
    sqlite.writes = 0;
    await store.apply({ deletes: rows, upserts: [rows[0]!] });
    expect(sqlite.writes).toBe(8);
    expect(await store.read("a", ["agent"])).toEqual([rows[0]]);
  });

  it("reads only the requested ids", async () => {
    const store = await openStore();
    await store.apply({
      upserts: [
        row("server-a", "agent", "agent-1", "one"),
        row("server-a", "agent", "agent-2", "two"),
      ],
      deletes: [],
    });

    expect(await store.read("server-a", ["agent"], ["agent-2"])).toEqual([
      row("server-a", "agent", "agent-2", "two"),
    ]);
  });

  it("rolls back a change set when one of its writes fails", async () => {
    const store = await openStore();
    const original = row("server-a", "agent", "agent-1", "original");
    await store.apply({ upserts: [original], deletes: [] });

    // The delete succeeds, then the insert hits a device error.
    sqlite.failingRun = (sql) => sql.includes("INSERT");
    await expect(
      store.apply({
        upserts: [row("server-a", "agent", "agent-2", "new")],
        deletes: [{ serverId: "server-a", kind: "agent", id: "agent-1" }],
      }),
    ).rejects.toThrow("disk I/O error");
    sqlite.failingRun = null;

    expect(await store.read("server-a", ["agent"])).toEqual([original]);
  });

  it("moves a host's rows to its new server id and can drop a host", async () => {
    const store = await openStore();
    await store.apply({
      upserts: [row("local:old", "agent", "agent-1", "kept"), row("server-b", "agent", "b", "{}")],
      deletes: [],
    });

    await store.renameHost("local:old", "server-a");
    expect(await store.read("local:old", ["agent"])).toEqual([]);
    expect(await store.read("server-a", ["agent"])).toEqual([
      row("server-a", "agent", "agent-1", "kept"),
    ]);

    await store.deleteHost("server-b");
    expect((await store.readAll()).map((host) => host.serverId)).toEqual(["server-a"]);
  });
});
