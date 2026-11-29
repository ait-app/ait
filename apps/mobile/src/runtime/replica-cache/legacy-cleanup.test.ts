import { beforeEach, describe, expect, it, vi } from "vitest";
// The test resolver prefers `.web.ts`; name the native implementation explicitly.
const legacyCleanupPath = "./legacy-cleanup.ts";
const { clearLegacyReplicaCache } = (await import(
  /* @vite-ignore */ legacyCleanupPath
)) as typeof import("./legacy-cleanup");

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    removeItem: async (key: string) => void storage.delete(key),
  },
}));

describe("clearLegacyReplicaCache on native", () => {
  beforeEach(() => {
    storage.clear();
  });

  it("removes the old replica blob and leaves other stored data alone", async () => {
    storage.set("@paseo:replica-cache", "{}");
    storage.set("@paseo:daemon-registry", "[]");

    await clearLegacyReplicaCache();

    expect([...storage.keys()]).toEqual(["@paseo:daemon-registry"]);
  });

  it("succeeds when there is nothing left to remove", async () => {
    await expect(clearLegacyReplicaCache()).resolves.toBeUndefined();
  });
});
