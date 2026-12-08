import { describe, expect, it, vi } from "vitest";
import { createUsageTrayCollector, type UsageTrayHost } from "./usage-tray-model";

const host: UsageTrayHost = {
  serverId: "mac",
  label: "Mac",
  isConnected: true,
  supportsUsage: true,
};
const answer = {
  requestId: "usage",
  fetchedAt: "2026-12-02T00:00:00Z",
  providers: [
    {
      providerId: "codex",
      displayName: "Codex",
      status: "available" as const,
      planLabel: "Pro",
      windows: [{ id: "5h", label: "5 hours", remainingPct: 74 }],
    },
  ],
};

type CollectorOptions = Parameters<typeof createUsageTrayCollector>[0];
type Rows = Parameters<CollectorOptions["publish"]>[0];

function setup(read: CollectorOptions["read"], isPublisher = async () => true) {
  let rows: Rows = [];
  const subscribers = new Set<() => void>();
  const publish = vi.fn(async (value: Rows) => {
    rows = value;
    for (const notify of subscribers) notify();
  });
  const collector = createUsageTrayCollector({
    read,
    publish,
    isPublisher,
    onPublishError: vi.fn(),
  });
  function until(predicate: (current: Rows) => boolean): Promise<Rows> {
    return new Promise((resolve) => {
      const check = () => {
        if (!predicate(rows)) return;
        subscribers.delete(check);
        resolve(rows);
      };
      subscribers.add(check);
      check();
    });
  }
  return { ...collector, until, publish };
}

describe("online device quotas", () => {
  it("sends only quota display fields across the renderer bridge", async () => {
    const window = { ...answer.providers[0].windows[0], usedPct: 26, resetsAt: answer.fetchedAt };
    const balance = { id: "wallet", label: "Wallet", unit: "usd" as const, remaining: 12 };
    const source = {
      ...answer.providers[0],
      fetchedAt: answer.fetchedAt,
      accountLabel: "user@example.test",
      error: "upstream diagnostics",
      details: [{ id: "account", label: "Account", value: "private" }],
      lastSuccessful: {
        fetchedAt: answer.fetchedAt,
        report: { status: "available" as const, windows: [window] },
      },
      windows: [{ ...window, runsOutAt: answer.fetchedAt }],
      balances: [{ ...balance, tone: "ok" as const }],
    };
    const collector = setup(async () => ({ ...answer, providers: [source] }));
    collector.setHosts([host]);
    const rows = await collector.until((entries) => entries[0]?.status === "ready");
    expect(rows[0].providers).toEqual([
      {
        ...answer.providers[0],
        fetchedAt: answer.fetchedAt,
        windows: [window],
        balances: [balance],
      },
    ]);
    collector.dispose();
  });

  it("deduplicates online hosts and never queries offline or unsupported ones", async () => {
    const read = vi.fn().mockResolvedValue(answer);
    const collector = setup(read);
    collector.setHosts([
      host,
      host,
      { ...host, serverId: "old", supportsUsage: false },
      { ...host, serverId: "offline", isConnected: false },
    ]);
    const rows = await collector.until((entries) =>
      entries.some((entry) => entry.status === "ready"),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith("mac", false);
    expect(rows.map((row) => row.status)).toEqual(["ready", "unsupported"]);
    collector.dispose();
  });

  it("publishes fast devices while others are still reading and ignores ordinary runtime ticks", async () => {
    let fail!: (error: Error) => void;
    const slow = new Promise<typeof answer>((_, reject) => {
      fail = reject;
    });
    const read = vi.fn(async (id: string) => (id === "slow" ? slow : answer));
    const collector = setup(read);
    const hosts = [host, { ...host, serverId: "slow" }];
    collector.setHosts(hosts);
    const partial = await collector.until((rows) => rows[0]?.status === "ready");
    expect(partial[1]?.status).toBe("loading");
    for (let tick = 0; tick < 8; tick++) collector.setHosts(hosts.map((entry) => ({ ...entry })));
    fail(Object.assign(new Error("RPC timed out"), { code: "DAEMON_REQUEST_TIMEOUT" }));
    const final = await collector.until((rows) => rows[1]?.status === "error");
    expect(final[0]).toEqual(partial[0]);
    expect(final[1]?.failure).toBe("timeout");
    expect(read).toHaveBeenCalledTimes(2);
    collector.dispose();
  });

  it("limits simultaneous requests and ignores disconnected devices' late responses", async () => {
    let release!: (value: typeof answer) => void;
    const slow = new Promise<typeof answer>((resolve) => {
      release = resolve;
    });
    const read = vi.fn(async (_id: string) => slow);
    const collector = setup(read);
    const hosts = Array.from({ length: 9 }, (_, index) => ({ ...host, serverId: String(index) }));
    collector.setHosts(hosts);
    await collector.until((rows) => rows.length === 9);
    expect(read).toHaveBeenCalledTimes(4);
    collector.setHosts(hosts.slice(1));
    release(answer);
    const final = await collector.until(
      (rows) => rows.length === 8 && rows.every((row) => row.status === "ready"),
    );
    expect(final.some((row) => row.serverId === "0")).toBe(false);
    expect(read).toHaveBeenCalledTimes(9);
    collector.dispose();
  });

  it("admits a new publisher and queues one forced reread when refresh is clicked mid-request", async () => {
    let elected = false;
    let checked!: () => void;
    const election = new Promise<void>((resolve) => {
      checked = resolve;
    });
    let complete!: (value: typeof answer) => void;
    const pending = new Promise<typeof answer>((resolve) => {
      complete = resolve;
    });
    const read = vi
      .fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValue({ ...answer, providers: [] });
    const collector = setup(read, async () => {
      checked();
      return elected;
    });
    collector.setHosts([host]);
    await election;
    expect(read).not.toHaveBeenCalled();
    elected = true;
    collector.refresh();
    await collector.until((rows) => rows.length === 1);
    collector.refresh(true);
    collector.refresh(true);
    complete(answer);
    await collector.until((rows) => rows[0]?.status === "ready" && !rows[0].providers.length);
    expect(read.mock.calls).toEqual([
      ["mac", false],
      ["mac", true],
    ]);
    collector.dispose();
  });
});
