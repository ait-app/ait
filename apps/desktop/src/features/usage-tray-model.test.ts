import { describe, expect, it } from "vitest";
import {
  UsageTraySnapshotSchema,
  UsageTrayUpdateSchema,
  quotaSnapshot,
} from "./usage-tray-model.js";

const provider = {
  providerId: "codex",
  displayName: "Codex",
  status: "available" as const,
  planLabel: "Pro",
  windows: [{ id: "primary", label: "5 hours", usedPct: 26 }],
};
const host = { serverId: "mac", label: "Mac", status: "ready" as const, providers: [provider] };

describe("quota snapshots", () => {
  it("translates built-in periods and balance labels while preserving custom names", () => {
    const snapshot = quotaSnapshot(
      {
        locale: "zh-CN",
        hosts: [
          {
            ...host,
            providers: [
              {
                ...provider,
                providerId: "claude",
                windows: [
                  { id: "weekly_model_opus", label: "Weekly · Opus" },
                  { id: "weekly", label: "Custom period" },
                ],
                balances: [{ id: "wallet", label: "DeepSeek total balance", unit: "cny" }],
              },
            ],
          },
        ],
      },
      null,
      1000,
    );
    const [report] = snapshot.reports;
    const week = new Intl.NumberFormat("zh-CN", {
      style: "unit",
      unit: "week",
      unitDisplay: "long",
    }).format(1);
    expect(report.windows.map(({ label }) => label)).toEqual([`${week} · Opus`, "Custom period"]);
    expect(report.balances[0].label).toMatch(/余额/);
  });
  it("does not add percentages across hosts or duplicate host identities", () => {
    const snapshot = quotaSnapshot(
      { hosts: [host, host, { ...host, serverId: "linux" }] },
      null,
      1000,
    );
    expect(snapshot.hostCount).toBe(2);
    expect(snapshot.reports).toHaveLength(2);
    expect(snapshot.reports.map((report) => report.windows[0]?.usedPct)).toEqual([26, 26]);
  });
  it("retains an offline pin without silently switching accounts", () => {
    const snapshot = quotaSnapshot({ hosts: [host] }, "offline", 1000);
    expect(snapshot.pinnedId).toBe("offline");
    expect(snapshot.reports.some((report) => report.id === snapshot.pinnedId)).toBe(false);
  });
  it("strips unrelated provider data before exporting to the widget", () => {
    const parsed = UsageTraySnapshotSchema.parse({
      hosts: [
        { ...host, providers: [{ ...provider, accountLabel: "private", error: "private error" }] },
      ],
    });
    expect(JSON.stringify(quotaSnapshot(parsed, null, 1000))).not.toContain("private");
  });
  it("accepts every native Antigravity bucket and isolates malformed providers on the same host", () => {
    const windows = Array.from({ length: 512 }, (_, i) => ({
      id: String(i),
      label: i === 0 ? "g".repeat(256) + " · " + "w".repeat(256) : "5 hours",
      remainingPct: 75,
    }));
    const antigravity = {
      ...provider,
      providerId: "antigravity",
      displayName: "Antigravity",
      windows,
    };
    const oversized = { ...provider, providerId: "bad", windows: [...windows, windows[0]] };
    const update = UsageTrayUpdateSchema.parse({
      hosts: [{ ...host, providers: [provider, antigravity, oversized, null] }],
    });
    expect("hosts" in update && update.hosts[0].providers).toEqual([
      provider,
      antigravity,
      { providerId: "bad", displayName: provider.displayName, status: "error", windows: [] },
    ]);
    expect(UsageTrayUpdateSchema.parse({ hosts: [{ ...host, providers: [null] }] })).toEqual({
      hosts: [
        {
          serverId: host.serverId,
          label: host.label,
          status: "error",
          failure: "invalid",
          providers: [],
        },
      ],
    });
  });
  it("rejects invalid numeric and oversized inputs", () => {
    expect(
      UsageTraySnapshotSchema.safeParse({
        hosts: [
          {
            ...host,
            providers: [{ ...provider, windows: [{ id: "p", label: "5h", usedPct: Infinity }] }],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      UsageTraySnapshotSchema.safeParse({ hosts: [{ ...host, label: "x".repeat(513) }] }).success,
    ).toBe(false);
  });
});
