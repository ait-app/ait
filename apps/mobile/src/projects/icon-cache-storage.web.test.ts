import { indexedDB as fakeIndexedDb } from "fake-indexeddb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectIconCacheStorage } from "./icon-cache-storage.web";

describe("web project icon cache storage", () => {
  beforeAll(() => {
    globalThis.indexedDB = fakeIndexedDb;
  });

  afterAll(() => {
    Reflect.deleteProperty(globalThis, "indexedDB");
  });

  it("reads nothing before a value is written", async () => {
    expect(await projectIconCacheStorage.getItem("@paseo:project-icon-cache:missing")).toBeNull();
  });

  it("returns the latest value written for a key", async () => {
    const key = "@paseo:project-icon-cache:written";
    await projectIconCacheStorage.setItem(key, "first");
    await projectIconCacheStorage.setItem(key, "second");

    expect(await projectIconCacheStorage.getItem(key)).toBe("second");
  });
});
