/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireBrowserInstallation } from "./browser-installation";

const POOL_KEY = "ait.browser.installations";
const TAB_KEY = "ait.browser.installation";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const nodeLock = (installationId: string) => `ait.browser.node.${installationId}`;

type LockCallback = (lock: { name: string } | null) => unknown;

/** The slice of the Web Locks API the module uses: exclusive locks, optionally non-blocking. */
function createLocks() {
  const held = new Set<string>();
  return {
    held,
    async request(name: string, optionsOrCallback: unknown, maybeCallback?: LockCallback) {
      const callback = (maybeCallback ?? optionsOrCallback) as LockCallback;
      const ifAvailable =
        typeof optionsOrCallback === "object" &&
        (optionsOrCallback as { ifAvailable?: boolean }).ifAvailable === true;
      if (held.has(name)) {
        if (ifAvailable) return callback(null);
        throw new Error(`test lock manager: "${name}" is contended`);
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

function savedPool(): unknown {
  return JSON.parse(localStorage.getItem(POOL_KEY) ?? "null");
}

describe("acquireBrowserInstallation", () => {
  let locks: ReturnType<typeof createLocks>;
  let nextId: number;

  function useLocks(value: unknown) {
    Object.defineProperty(navigator, "locks", { configurable: true, value });
  }

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    locks = createLocks();
    useLocks(locks);
    nextId = 100;
    vi.spyOn(crypto, "randomUUID").mockImplementation(
      () => id(nextId++) as ReturnType<typeof crypto.randomUUID>,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "locks");
    localStorage.clear();
    sessionStorage.clear();
  });

  describe("without the Web Locks API", () => {
    beforeEach(() => useLocks(undefined));

    it("keeps the installation this tab already used", async () => {
      sessionStorage.setItem(TAB_KEY, id(1));

      const lease = await acquireBrowserInstallation();

      expect(lease.installationId).toBe(id(1));
      expect(sessionStorage.getItem(TAB_KEY)).toBe(id(1));
      expect(() => lease.release()).not.toThrow();
    });

    it("creates an installation for a new tab, or when the saved one is malformed", async () => {
      const fresh = await acquireBrowserInstallation();
      expect(fresh.installationId).toBe(id(100));
      expect(sessionStorage.getItem(TAB_KEY)).toBe(id(100));

      sessionStorage.setItem(TAB_KEY, "not-an-installation-id");
      const replaced = await acquireBrowserInstallation();
      expect(replaced.installationId).toBe(id(101));
      expect(sessionStorage.getItem(TAB_KEY)).toBe(id(101));
    });
  });

  it("replaces the held installation even in a full pool without disturbing other tabs", async () => {
    const pool = Array.from({ length: 16 }, (_, i) => id(i));
    localStorage.setItem(POOL_KEY, JSON.stringify(pool));
    const old = await acquireBrowserInstallation();
    const fresh = await acquireBrowserInstallation({ previous: old.installationId, next: id(99) });
    old.release();
    expect(savedPool()).toEqual([...pool.slice(1), id(99)]);
    expect(locks.held.has(nodeLock(id(99)))).toBe(true);
    await vi.waitFor(() => expect(locks.held.has(nodeLock(old.installationId))).toBe(false));
    fresh.release();
    await vi.waitFor(() => expect(locks.held.size).toBe(0));
    const restarted = await acquireBrowserInstallation();
    expect(restarted.installationId).toBe(id(99));
    restarted.release();
  });

  it("creates and remembers an installation for the first tab", async () => {
    const lease = await acquireBrowserInstallation();

    expect(lease.installationId).toBe(id(100));
    expect(savedPool()).toEqual([id(100)]);
    expect(sessionStorage.getItem(TAB_KEY)).toBe(id(100));
    expect(locks.held.has(nodeLock(id(100)))).toBe(true);
    // The pool lock is only held while choosing.
    expect(locks.held.has("ait.browser.installation-pool")).toBe(false);
  });

  it("holds the installation until the lease is released", async () => {
    const lease = await acquireBrowserInstallation();

    lease.release();
    await vi.waitFor(() => expect(locks.held.has(nodeLock(id(100)))).toBe(false));
  });

  it("gives a reloaded tab the installation it had before", async () => {
    localStorage.setItem(POOL_KEY, JSON.stringify([id(1), id(2), id(3)]));
    sessionStorage.setItem(TAB_KEY, id(3));

    const lease = await acquireBrowserInstallation();

    expect(lease.installationId).toBe(id(3));
    expect(savedPool()).toEqual([id(1), id(2), id(3)]);
  });

  it("adds a tab's own installation to the pool when the pool forgot it", async () => {
    localStorage.setItem(POOL_KEY, JSON.stringify([id(1)]));
    sessionStorage.setItem(TAB_KEY, id(7));

    const lease = await acquireBrowserInstallation();

    expect(lease.installationId).toBe(id(7));
    expect(savedPool()).toEqual([id(1), id(7)]);
  });

  it("gives a duplicated tab a different installation than the tab it was copied from", async () => {
    const original = await acquireBrowserInstallation();
    // Duplicating a tab copies its sessionStorage, including the preferred installation.
    expect(sessionStorage.getItem(TAB_KEY)).toBe(original.installationId);

    const duplicate = await acquireBrowserInstallation();

    expect(duplicate.installationId).toBe(id(101));
    expect(duplicate.installationId).not.toBe(original.installationId);
    expect(savedPool()).toEqual([id(100), id(101)]);
    expect(sessionStorage.getItem(TAB_KEY)).toBe(id(101));
  });

  it("reuses a free installation from the pool before creating another", async () => {
    localStorage.setItem(POOL_KEY, JSON.stringify([id(1), id(2)]));
    locks.held.add(nodeLock(id(1)));

    const lease = await acquireBrowserInstallation();

    expect(lease.installationId).toBe(id(2));
    expect(savedPool()).toEqual([id(1), id(2)]);
    expect(crypto.randomUUID).not.toHaveBeenCalled();
  });

  it("reuses an installation once the tab that held it has released it", async () => {
    const first = await acquireBrowserInstallation();
    first.release();
    await vi.waitFor(() => expect(locks.held.size).toBe(0));
    sessionStorage.clear();

    const second = await acquireBrowserInstallation();

    expect(second.installationId).toBe(first.installationId);
    expect(savedPool()).toEqual([id(100)]);
  });

  it("ignores unreadable or malformed pool metadata", async () => {
    localStorage.setItem(POOL_KEY, "{not json");
    const fromCorrupt = await acquireBrowserInstallation();
    expect(fromCorrupt.installationId).toBe(id(100));
    expect(savedPool()).toEqual([id(100)]);
    fromCorrupt.release();
    await vi.waitFor(() => expect(locks.held.size).toBe(0));

    sessionStorage.clear();
    localStorage.setItem(POOL_KEY, JSON.stringify({ not: "a list" }));
    expect((await acquireBrowserInstallation()).installationId).toBe(id(101));
  });

  it("drops invalid and duplicate entries from the saved pool", async () => {
    localStorage.setItem(POOL_KEY, JSON.stringify([id(1), "bogus", 42, id(1), id(2)]));
    locks.held.add(nodeLock(id(1)));

    const lease = await acquireBrowserInstallation();

    expect(lease.installationId).toBe(id(2));
    expect(savedPool()).toEqual([id(1), id(2)]);
  });

  it("refuses another tab when all sixteen installations are in use", async () => {
    const pool = Array.from({ length: 16 }, (_, index) => id(index + 1));
    localStorage.setItem(POOL_KEY, JSON.stringify(pool));
    for (const installationId of pool) locks.held.add(nodeLock(installationId));
    sessionStorage.setItem(TAB_KEY, id(50));

    await expect(acquireBrowserInstallation()).rejects.toThrow(
      "Close another AIT client tab before opening a new one.",
    );

    expect(savedPool()).toEqual(pool);
    expect(crypto.randomUUID).not.toHaveBeenCalled();
  });

  it("never tracks more than sixteen installations", async () => {
    const pool = Array.from({ length: 20 }, (_, index) => id(index + 1));
    localStorage.setItem(POOL_KEY, JSON.stringify(pool));

    const lease = await acquireBrowserInstallation();

    expect(lease.installationId).toBe(id(1));
    expect(savedPool()).toEqual(pool.slice(0, 16));
  });

  it("releases the installation again when it cannot be saved", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });

    await expect(acquireBrowserInstallation()).rejects.toThrow("quota exceeded");

    await vi.waitFor(() => expect(locks.held.size).toBe(0));
  });

  it("surfaces a lock manager failure instead of hanging", async () => {
    const failing = createLocks();
    const request = failing.request.bind(failing);
    failing.request = async (name, optionsOrCallback, maybeCallback) => {
      if (name.startsWith("ait.browser.node.")) throw new Error("locks unavailable");
      return request(name, optionsOrCallback, maybeCallback);
    };
    useLocks(failing);

    await expect(acquireBrowserInstallation()).rejects.toThrow("locks unavailable");
  });
});
