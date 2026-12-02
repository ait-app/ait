import type { ProviderUsageListResponseMessage } from "@ait/protocol/messages";

export interface UsageTrayHost {
  serverId: string;
  label: string;
  isConnected: boolean;
  supportsUsage: boolean;
}

type ProviderUsage = ProviderUsageListResponseMessage["payload"];

/** Only presentation fields leave the renderer through the quota IPC. */
function trayProvider(provider: ProviderUsage["providers"][number]) {
  return {
    providerId: provider.providerId,
    displayName: provider.displayName,
    status: provider.status,
    planLabel: provider.planLabel,
    fetchedAt: provider.fetchedAt,
    windows: provider.windows.map(({ id, label, shortLabel, usedPct, remainingPct, resetsAt }) => ({
      id,
      label,
      shortLabel,
      usedPct,
      remainingPct,
      resetsAt,
    })),
    balances: provider.balances?.map(({ id, label, remaining, unit, resetsAt }) => ({
      id,
      label,
      remaining,
      unit,
      resetsAt,
    })),
  };
}

interface HostReading {
  serverId: string;
  label: string;
  status: "ready" | "loading" | "error" | "unsupported";
  observedAt?: number;
  failure?: "timeout" | "disconnected" | "denied" | "invalid" | "requestFailed" | "unsupported";
  providers: ReturnType<typeof trayProvider>[];
}

interface HostSlot {
  reading: HostReading;
  running: boolean;
  next: "read" | "force" | null;
}

function failureReason(error: unknown): HostReading["failure"] {
  if (!(error instanceof Error)) return "requestFailed";
  const code = "code" in error ? error.code : undefined;
  if (code === "DAEMON_REQUEST_TIMEOUT") return "timeout";
  if (code === "DAEMON_CONNECTION_LOST" || error.message === "Host disconnected")
    return "disconnected";
  if (code === "forbidden" || code === "permission_denied") return "denied";
  if (code === "unknown_method" || code === "unsupported_request") return "unsupported";
  if (error.name === "DaemonProtocolError") return "invalid";
  return "requestFailed";
}

export function createUsageTrayCollector(options: {
  isPublisher: () => Promise<boolean>;
  read: (serverId: string, force: boolean) => Promise<ProviderUsage>;
  publish: (hosts: HostReading[]) => Promise<unknown>;
  onPublishError: () => void;
}) {
  const slots = new Map<string, HostSlot>();
  let active = 0;
  let flushing = false;
  let dirty = true;
  let disposed = false;
  let initialized = false;

  async function read(slot: HostSlot, force: boolean) {
    const { serverId } = slot.reading;
    active++;
    slot.running = true;
    try {
      const { providers } = await options.read(serverId, force);
      slot.reading = {
        ...slot.reading,
        status: "ready",
        providers: providers.map(trayProvider),
        observedAt: Date.now(),
        failure: undefined,
      };
    } catch (error) {
      slot.reading = {
        ...slot.reading,
        status: "error",
        providers: [],
        observedAt: Date.now(),
        failure: failureReason(error),
      };
    } finally {
      active--;
      slot.running = false;
      if (slots.get(serverId) === slot) dirty = true;
      void flush();
    }
  }

  async function flush() {
    if (flushing || disposed) return;
    flushing = true;
    try {
      if (!(await options.isPublisher())) return;
      while (!disposed) {
        for (const slot of slots.values()) {
          if (active >= 4) break;
          if (slot.running || !slot.next) continue;
          const force = slot.next === "force";
          slot.next = null;
          void read(slot, force);
        }
        if (!dirty) return;
        dirty = false;
        await options.publish(Array.from(slots.values(), (slot) => slot.reading));
      }
    } catch {
      dirty = true;
      if (!disposed) options.onPublishError();
    } finally {
      flushing = false;
    }
  }

  return {
    setHosts(hosts: readonly UsageTrayHost[]) {
      let changed = !initialized;
      initialized = true;
      const online = new Set<string>();
      for (const host of hosts) {
        if (!host.isConnected) continue;
        online.add(host.serverId);
        const slot = slots.get(host.serverId);
        if (!slot || host.supportsUsage !== (slot.reading.status !== "unsupported")) {
          slots.set(host.serverId, {
            reading: {
              serverId: host.serverId,
              label: host.label,
              status: host.supportsUsage ? "loading" : "unsupported",
              providers: [],
            },
            next: host.supportsUsage ? "read" : null,
            running: false,
          });
          changed = true;
        } else if (host.label !== slot.reading.label) {
          slot.reading = { ...slot.reading, label: host.label };
          changed = true;
        }
      }
      for (const id of slots.keys()) {
        if (!online.has(id)) {
          slots.delete(id);
          changed = true;
        }
      }
      if (changed) {
        dirty = true;
        void flush();
      }
    },
    refresh(force = false) {
      for (const slot of slots.values()) {
        if (slot.reading.status === "unsupported") continue;
        if (force) slot.next = "force";
        else if (!slot.running) slot.next ??= "read";
      }
      void flush();
    },
    dispose() {
      disposed = true;
      slots.clear();
    },
  };
}
