import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonStartServiceDeps } from "./daemon-start-service";

// The singleton never starts a daemon here; keep the desktop bridge and its imports out of the
// module graph that every reload in this file re-evaluates.
vi.mock("@/desktop/daemon/desktop-daemon", () => ({ startDesktopDaemon: vi.fn() }));

const GLOBAL_KEY = "__paseoDaemonStartService";
const runtimeGlobal = globalThis as Record<string, unknown>;

function deps(): DaemonStartServiceDeps {
  return {
    store: { getHosts: () => [], upsertConnectionFromListen: vi.fn() },
  } as unknown as DaemonStartServiceDeps;
}

async function loadModule() {
  vi.resetModules();
  return import("./daemon-start-service");
}

describe("getDaemonStartService", () => {
  beforeEach(() => {
    delete runtimeGlobal[GLOBAL_KEY];
  });

  afterEach(() => {
    delete runtimeGlobal[GLOBAL_KEY];
    vi.resetModules();
  });

  it("hands every caller the same service", async () => {
    const { getDaemonStartService, DaemonStartService } = await loadModule();

    const first = getDaemonStartService(deps());
    const second = getDaemonStartService(deps());

    expect(first).toBeInstanceOf(DaemonStartService);
    expect(second).toBe(first);
  });

  it("keeps the running service when the module is reloaded, as fast refresh does", async () => {
    const original = (await loadModule()).getDaemonStartService(deps());

    const reloaded = (await loadModule()).getDaemonStartService(deps());

    expect(reloaded).toBe(original);
  });

  it("creates a service when the global slot holds nothing usable", async () => {
    runtimeGlobal[GLOBAL_KEY] = null;
    const { getDaemonStartService, DaemonStartService } = await loadModule();

    const service = getDaemonStartService(deps());

    expect(service).toBeInstanceOf(DaemonStartService);
    expect(runtimeGlobal[GLOBAL_KEY]).toBe(service);
  });
});
