import {
  IDBKeyRange as FakeIDBKeyRange,
  IDBObjectStore as FakeIDBObjectStore,
  indexedDB as fakeIndexedDb,
} from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import { runReplicaRowStoreContract } from "./row-store.contract";
import { createIndexedDbReplicaRowStore } from "./row-store.web";

globalThis.indexedDB = fakeIndexedDb;
globalThis.IDBKeyRange = FakeIDBKeyRange;

let databaseSequence = 0;

runReplicaRowStoreContract("IndexedDB", async () => {
  const databaseName = `replica-row-store-test-${databaseSequence++}`;
  return {
    store: createIndexedDbReplicaRowStore({ databaseName, schemaVersion: 1 }),
    async openWithSchemaVersion(schemaVersion) {
      const store = createIndexedDbReplicaRowStore({ databaseName, schemaVersion });
      await store.open();
      return store;
    },
  };
});

it("uses exact IndexedDB keys for targeted rows instead of scanning the host", async () => {
  const store = createIndexedDbReplicaRowStore({
    databaseName: `replica-row-store-targeted-${databaseSequence++}`,
    schemaVersion: 1,
  });
  await store.open();
  await store.apply({
    upserts: [
      { serverId: "server-a", kind: "agent", id: "agent-1", payload: "agent" },
      { serverId: "server-a", kind: "workspace", id: "workspace-1", payload: "workspace" },
    ],
    deletes: [],
  });
  const get = vi.spyOn(FakeIDBObjectStore.prototype, "get");
  const getAll = vi.spyOn(FakeIDBObjectStore.prototype, "getAll");

  expect(await store.read("server-a", ["agent"], ["agent-1"])).toEqual([
    { serverId: "server-a", kind: "agent", id: "agent-1", payload: "agent" },
  ]);
  expect(get).toHaveBeenCalledWith(["server-a", "agent", "agent-1"]);
  expect(getAll).not.toHaveBeenCalled();

  get.mockRestore();
  getAll.mockRestore();
});

it("refuses reads before it opens, except reads that ask for nothing", async () => {
  const store = createIndexedDbReplicaRowStore({
    databaseName: `replica-row-store-unopened-${databaseSequence++}`,
    schemaVersion: 1,
  });
  expect(await store.read("server-a", [])).toEqual([]);
  expect(await store.read("server-a", ["agent"], [])).toEqual([]);
  await expect(store.read("server-a", ["agent"])).rejects.toThrow(
    "Replica row store has not been opened",
  );
});

it("returns rows ordered by kind and then id", async () => {
  const store = createIndexedDbReplicaRowStore({
    databaseName: `replica-row-store-order-${databaseSequence++}`,
    schemaVersion: 1,
  });
  await store.open();
  await store.apply({
    upserts: [
      { serverId: "s", kind: "workspace", id: "w-2", payload: "" },
      { serverId: "s", kind: "workspace", id: "w-1", payload: "" },
      { serverId: "s", kind: "agent", id: "a-1", payload: "" },
    ],
    deletes: [],
  });
  const rows = await store.read("s", ["workspace", "agent"], ["w-2", "w-1", "a-1"]);
  expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual([
    "agent:a-1",
    "workspace:w-1",
    "workspace:w-2",
  ]);
  await store.renameHost("s", "s");
  expect((await store.readAll()).map((host) => host.serverId)).toEqual(["s"]);
});

it("reports a database it cannot open and retries the open later", async () => {
  const databaseName = `replica-row-store-newer-${databaseSequence++}`;
  await new Promise<void>((resolve, reject) => {
    const request = fakeIndexedDb.open(databaseName, 999);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
    request.onerror = () => reject(request.error);
  });
  const store = createIndexedDbReplicaRowStore({ databaseName, schemaVersion: 1 });

  await expect(store.open()).rejects.toBeTruthy();
  await expect(store.open()).rejects.toBeTruthy();
  await expect(store.read("s", ["agent"])).rejects.toThrow("Replica row store has not been opened");
});
