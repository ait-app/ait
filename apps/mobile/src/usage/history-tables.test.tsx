/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  combineUsageHistory,
  type HistoryRange,
  type LedgerHostInput,
  type LedgerRow,
} from "./history-model";
import { UsageHistoryBody } from "./history-tables";

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
// The loading and empty messages live beside the report list, whose cards read the host runtime.
vi.mock("./queries", () => ({
  useReportRefresh: () => ({ refresh: () => {}, refreshState: "idle" }),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({ DropdownMenuTrigger: () => null }));

const NOW = Date.parse("2026-11-11T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const retry = vi.fn();
const noTokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

function row(key: LedgerRow["key"], figures: Partial<LedgerRow> = {}): LedgerRow {
  return {
    key,
    calls: 2,
    failedCalls: 0,
    requests: 3,
    inputTokens: 1_000,
    outputTokens: 500,
    cacheReadTokens: 3_000,
    cacheWriteTokens: 0,
    reportedCostUsd: 0,
    costReportedRequests: 0,
    lowerBoundCalls: 0,
    missingCalls: 0,
    ...figures,
  };
}

/** A summary whose host started recording `since`, asked for a range starting 7 days ago. */
function ready(rows: LedgerRow[], since = NOW - 30 * DAY_MS) {
  return {
    data: { requestId: "r", rows, since, from: NOW - 7 * DAY_MS },
    error: null,
    isFetching: false,
  };
}

function host(input: Partial<LedgerHostInput>): LedgerHostInput {
  return {
    serverId: "laptop",
    label: "Laptop",
    isConnected: true,
    supportsLedger: true,
    byModel: ready([]),
    byDay: ready([]),
    ...input,
  };
}

function renderHistory(hosts: LedgerHostInput[], range?: HistoryRange) {
  return render(
    <UsageHistoryBody history={combineUsageHistory(hosts)} range={range} onRetry={retry} />,
  );
}

/** A bar's height in the per-day chart, by the day its column is labelled with. */
function barHeight(day: string): string | undefined {
  const column = within(screen.getByTestId("usage-history-chart"))
    .getAllByLabelText(new RegExp(`^${day} · `))
    .at(0);
  return (column?.firstElementChild as HTMLElement | null)?.style.height;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("UsageHistoryBody", () => {
  it("shows the range's totals as tiles, with cache hit rate and cost only when there are any", () => {
    renderHistory([
      host({
        byModel: ready([
          row({ provider: "claude", model: "opus" }, { failedCalls: 1 }),
          row(
            { provider: "codex", model: "gpt" },
            { reportedCostUsd: 0.25, costReportedRequests: 3 },
          ),
        ]),
        byDay: ready([row({ day: "2026-11-10" })]),
      }),
    ]);

    const totals = screen.getByTestId("usage-history-totals").textContent;
    expect(totals).toContain("Tokens9K");
    expect(totals).toContain("Calls4Failed 1");
    expect(totals).toContain("Requests6");
    expect(totals).toContain("Cache hit rate75%");
    expect(totals).toContain("Reported cost$0.25");
  });

  it("leaves out the cache and cost tiles when nothing was cached or priced", () => {
    renderHistory([
      host({
        byModel: ready([
          row({ provider: "claude", model: "opus" }, { inputTokens: 0, cacheReadTokens: 0 }),
        ]),
      }),
    ]);

    const totals = screen.getByTestId("usage-history-totals").textContent;
    expect(totals).toBe("Tokens500Calls2Requests3");
  });

  it("breaks the calls down by provider, by model and by day", () => {
    renderHistory([
      host({
        byModel: ready([
          row({ provider: "claude", model: "opus" }),
          row({ provider: "claude", model: "" }, { inputTokens: 10_000 }),
          row({ provider: "custom-thing", model: "m1" }, { failedCalls: 2 }),
        ]),
        byDay: ready([row({ day: "2026-11-09" }), row({ day: "2026-11-10" })]),
      }),
    ]);

    const byProvider = screen.getByTestId("usage-history-by-provider");
    expect(byProvider.textContent).toContain("By provider");
    // Claude's two models roll up into one provider row; an unknown provider reads as its ID.
    expect(within(byProvider).getByText("Claude")).toBeTruthy();
    expect(within(byProvider).getByText("custom-thing")).toBeTruthy();
    expect(byProvider.textContent).toContain("Tokens 18K");

    const byModel = screen.getByTestId("usage-history-by-model");
    expect(within(byModel).getByText("Claude · opus")).toBeTruthy();
    expect(within(byModel).getByText("Claude · Unknown model")).toBeTruthy();
    expect(
      within(byModel).getByText(
        "Calls 2 · Failed 2 · Requests 3 · Input 1K · Output 500 · Cache read 3K · Cache write 0 · Cache hit 75%",
      ),
    ).toBeTruthy();

    const byDay = screen.getByTestId("usage-history-by-day");
    // Newest day first.
    expect(byDay.textContent?.indexOf("Nov 10")).toBeLessThan(
      byDay.textContent?.indexOf("Nov 9") ?? -1,
    );
  });

  it("draws each provider's and model's share of the tokens, but none for days", () => {
    const { container } = renderHistory([
      host({
        byModel: ready([
          row({ provider: "claude", model: "opus" }, { inputTokens: 5_500, cacheReadTokens: 0 }),
          row({ provider: "codex", model: "gpt" }, { inputTokens: 1_500, cacheReadTokens: 0 }),
        ]),
        byDay: ready([row({ day: "2026-11-10" })]),
      }),
    ]);

    const shares = (testID: string) =>
      [...screen.getByTestId(testID).querySelectorAll<HTMLElement>("div")]
        .filter((node) => node.style.width.endsWith("%") && node.style.height === "100%")
        .map((node) => node.style.width);
    expect(shares("usage-history-by-provider")).toEqual(["75%", "25%"]);
    expect(shares("usage-history-by-model")).toEqual(["75%", "25%"]);
    expect(shares("usage-history-by-day")).toEqual([]);
    expect(container.textContent).not.toContain("Unable to load");
  });

  it("excludes zero-token rows from the tables and totals", () => {
    const noUsage = {
      ...noTokens,
      calls: 207,
      failedCalls: 11,
      requests: 3,
      reportedCostUsd: 0.25,
      costReportedRequests: 3,
    };
    renderHistory([
      host({
        byModel: ready([
          row({ provider: "claude", model: "opus" }, { ...noTokens, cacheWriteTokens: 1 }),
          row({ provider: "claude", model: "sonnet" }, noUsage),
          row({ provider: "codex", model: "gpt" }, noUsage),
        ]),
        byDay: ready([row({ day: "2026-11-09" }, noUsage), row({ day: "2026-11-10" })]),
      }),
    ]);

    expect(screen.getByTestId("usage-history-totals").textContent).toBe(
      "Tokens1Calls2Requests3Cache hit rate0%",
    );
    const byProvider = within(screen.getByTestId("usage-history-by-provider"));
    expect(byProvider.getByText("Claude")).toBeTruthy();
    expect(byProvider.queryByText("Codex")).toBeNull();
    expect(byProvider.getByText(/^Calls 2 · Requests 3/)).toBeTruthy();
    const byModel = within(screen.getByTestId("usage-history-by-model"));
    expect(byModel.getByText("Claude · opus")).toBeTruthy();
    expect(byModel.queryByText("Claude · sonnet")).toBeNull();
    expect(byModel.queryByText("Codex · gpt")).toBeNull();
    expect(screen.getByTestId("usage-history-by-day").textContent).not.toContain("Nov 9");
  });

  it("shows the empty state when no rows have token usage", () => {
    renderHistory([
      host({
        byModel: ready([row({ provider: "codex", model: "gpt" }, noTokens)]),
        byDay: ready([row({ day: "2026-11-10" }, noTokens)]),
      }),
    ]);

    expect(screen.getByText("No token usage in this period")).toBeTruthy();
    expect(screen.queryByTestId("usage-history-totals")).toBeNull();
    expect(screen.queryByTestId("usage-history-by-model")).toBeNull();
    expect(screen.queryByTestId("usage-history-by-day")).toBeNull();
  });

  it("shows nothing but a loading message until every host has answered", () => {
    renderHistory([
      host({ byModel: ready([row({ provider: "codex", model: "gpt" })]) }),
      host({
        serverId: "server",
        label: "Server",
        byModel: { data: undefined, error: null, isFetching: true },
        byDay: { data: undefined, error: null, isFetching: true },
      }),
    ]);

    expect(screen.getByText("Loading usage...")).toBeTruthy();
    expect(screen.queryByTestId("usage-history-by-model")).toBeNull();
    expect(screen.queryByTestId("usage-history-totals")).toBeNull();
  });

  it("names a failed host with its reason and retries on request", () => {
    renderHistory([
      host({
        serverId: "server",
        label: "Server",
        byModel: { data: undefined, error: new Error("disk full"), isFetching: false },
      }),
    ]);

    expect(screen.getByText("Unable to load usage history from Server: disk full")).toBeTruthy();
    expect(screen.queryByTestId("usage-history-totals")).toBeNull();
    fireEvent.click(screen.getByText("Try again"));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("notes hosts that were not counted and where the recording starts", () => {
    const since = Date.parse("2026-11-08T12:00:00Z");
    renderHistory([
      host({
        byModel: ready([row({ provider: "claude", model: "opus" })], since),
        byDay: ready([row({ day: "2026-11-10" })], since),
      }),
      host({ serverId: "away", label: "Away", isConnected: false }),
      host({
        serverId: "old",
        label: "Old",
        byModel: {
          data: undefined,
          error: Object.assign(new Error("x"), { code: "unsupported_capability" }),
          isFetching: false,
        },
      }),
    ]);

    expect(
      screen.getByText("Usage history starts Nov 8, 2026. Nothing earlier was recorded."),
    ).toBeTruthy();
    expect(screen.getByText("Not counted, unable to reach: Away")).toBeTruthy();
    expect(screen.getByText("Usage history is not recorded on Old")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("has no notes when every host answered for the whole range", () => {
    const { container } = renderHistory([
      host({ byModel: ready([row({ provider: "claude", model: "opus" })]) }),
    ]);

    expect(container.textContent).not.toContain("Not counted");
    expect(container.textContent).not.toContain("Usage history starts");
    expect(container.textContent).not.toContain("not recorded");
  });
});

describe("tokens per day chart", () => {
  const days = [
    row({ day: "2026-11-10" }, { inputTokens: 8_000, outputTokens: 0, cacheReadTokens: 0 }),
    row({ day: "2026-11-08" }, { inputTokens: 2_000, outputTokens: 0, cacheReadTokens: 0 }),
    row({ day: "2026-11-06" }, { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0 }),
  ];
  const charted = [
    host({ byModel: ready([row({ provider: "claude", model: "opus" })]), byDay: ready(days) }),
  ];

  it("draws one bar per day of the range, scaled to the busiest day", () => {
    renderHistory(charted, "7d");

    const chart = screen.getByTestId("usage-history-chart");
    expect(chart.textContent).toContain("Tokens per day");
    expect(chart.textContent).toContain("Peak 8K");
    // The range ending now touches eight UTC days; the axis names the first and the last.
    expect(within(chart).getAllByLabelText(/ · Tokens /)).toHaveLength(8);
    expect(chart.textContent).toContain("Nov 4");
    expect(chart.textContent).toContain("Nov 11");
    expect(barHeight("Nov 10")).toBe("88px");
    expect(barHeight("Nov 8")).toBe("22px");
    expect(within(chart).getByLabelText("Nov 10 · Tokens 8K")).toBeTruthy();
  });

  it("keeps a sliver for a day with few tokens and draws nothing for a day with none", () => {
    renderHistory(charted, "7d");

    expect(barHeight("Nov 6")).toBe("2px");
    expect(barHeight("Nov 7")).toBe("0px");
  });

  it("has no chart for a 24-hour range, or when no range is given", () => {
    renderHistory(charted, "24h");
    expect(screen.queryByTestId("usage-history-chart")).toBeNull();
    expect(screen.getByTestId("usage-history-by-day")).toBeTruthy();
    cleanup();

    renderHistory(charted);
    expect(screen.queryByTestId("usage-history-chart")).toBeNull();
  });

  it("has no chart when no day in the range has tokens", () => {
    renderHistory(
      [
        host({
          byModel: ready([row({ provider: "claude", model: "opus" })]),
          byDay: ready([row({ day: "2026-11-10" }, noTokens)]),
        }),
      ],
      "7d",
    );

    expect(screen.queryByTestId("usage-history-chart")).toBeNull();
    expect(screen.getByTestId("usage-history-totals")).toBeTruthy();
  });
});
