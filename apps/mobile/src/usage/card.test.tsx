/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { UsageCard } from "./card";
import type { UsageDisplay } from "./display";
import type { UsageRefresh } from "./model";
import type { UsageReportEntry } from "./types";

const env = vi.hoisted(() => ({
  compact: false,
  refreshState: "idle" as string,
  refresh: undefined as unknown,
  refreshArgs: [] as unknown[][],
  providerIcons: [] as string[],
}));

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => env.compact,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({ DropdownMenuTrigger: () => null }));
vi.mock("./queries", () => ({
  useReportRefresh: (...args: unknown[]) => {
    env.refreshArgs.push(args);
    return { refresh: env.refresh, refreshState: env.refreshState };
  },
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (sourceId: string) => {
    env.providerIcons.push(sourceId);
    return () => <span data-testid={`provider-icon-${sourceId}`} />;
  },
}));
vi.mock("@/hooks/use-compact-time-ago", () => ({ useCompactTimeAgo: () => "2m" }));

const NOW = Date.parse("2026-10-10T12:00:00Z");
const refresh = vi.fn();
const togglePin = vi.fn();
const display: UsageDisplay = {
  displayAs: "used",
  setDisplayAs: vi.fn(),
  isPinned: () => false,
  togglePin,
};

const entry: UsageReportEntry = {
  id: "codex",
  sourceId: "codex",
  sourceLabel: "Codex",
  account: { label: "selected@example.test" },
  fetchedAt: "2026-10-10T11:58:00Z",
  report: {
    status: "available",
    planLabel: "Plus",
    windows: [
      { id: "primary", label: "Session", usedPct: 25, remainingPct: 75 },
      { id: "weekly", label: "Weekly", usedPct: 95 },
    ],
  },
};

function renderCard(
  props: Partial<React.ComponentProps<typeof UsageCard>> & { refreshState?: UsageRefresh } = {},
) {
  const { refreshState = "idle", ...cardProps } = props;
  env.refreshState = refreshState;
  return render(
    <UsageCard
      serverId="host"
      entry={entry}
      display={display}
      pinnable
      refreshable
      {...cardProps}
    />,
  );
}

function fillWidths(container: HTMLElement): string[] {
  // A meter is a track holding one fill, sized as a percent of the track.
  return [...container.querySelectorAll<HTMLElement>("div")]
    .filter((node) => node.style.width.endsWith("%") && node.style.height === "100%")
    .map((node) => node.style.width);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  env.compact = false;
  env.refresh = refresh;
  env.refreshArgs = [];
  env.providerIcons = [];
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("UsageCard", () => {
  it("shows the source, plan, account and each window's used share with a matching meter", () => {
    const { container } = renderCard();

    const card = screen.getByTestId("usage-report-codex");
    expect(card.textContent).toContain("Codex");
    expect(card.textContent).toContain("Plus");
    expect(screen.getByTestId("usage-account").textContent).toBe("selected@example.test");
    expect(card.textContent).toContain("Session25%");
    expect(card.textContent).toContain("Weekly95%");
    expect(fillWidths(container)).toEqual(["25%", "95%"]);
    // An available report has no status chip and no login message.
    expect(card.textContent).not.toContain("Unavailable");
    expect(screen.queryByTestId("usage-login-error")).toBeNull();
    expect(env.providerIcons).toContain("codex");
  });

  it("reads percents as what is left when the device prefers remaining", () => {
    const { container } = renderCard({ display: { ...display, displayAs: "remaining" } });

    expect(screen.getByTestId("usage-report-codex").textContent).toContain("75% left");
    expect(screen.getByTestId("usage-report-codex").textContent).toContain("5% left");
    expect(fillWidths(container)).toEqual(["75%", "5%"]);
  });

  it("pins a window from its row, naming what it pins and whether it is pinned", () => {
    renderCard({
      display: { ...display, isPinned: (pin) => pin.windowId === "weekly" },
    });

    const session = screen.getByTestId("usage-pin-codex-primary");
    const weekly = screen.getByTestId("usage-pin-codex-weekly");
    expect(session.getAttribute("role")).toBe("checkbox");
    expect(session.getAttribute("aria-label")).toBe("Pin Codex Session, 25%");
    expect(session.getAttribute("aria-checked")).toBe("false");
    expect(weekly.getAttribute("aria-checked")).toBe("true");
    expect(session.querySelector('[data-testid="usage-pin-glyph-unpinned"]')).not.toBeNull();
    expect(weekly.querySelector('[data-testid="usage-pin-glyph-pinned"]')).not.toBeNull();

    fireEvent.click(weekly);
    expect(togglePin).toHaveBeenCalledExactlyOnceWith({ sourceId: "codex", windowId: "weekly" });
  });

  it("draws plain rows with no pin control where windows cannot be pinned", () => {
    renderCard({ pinnable: false });

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByTestId("usage-pin-glyph-unpinned")).toBeNull();
    expect(screen.getByTestId("usage-report-codex").textContent).toContain("Session25%");
  });

  it("refreshes this report for the agent it belongs to", () => {
    renderCard({ agentId: "agent-1" });

    expect(env.refreshArgs.at(-1)).toEqual(["host", "codex", "agent-1"]);
    const button = screen.getByTestId("usage-refresh");
    expect(button.getAttribute("aria-label")).toBe("Refresh Codex");
    fireEvent.click(button);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("disables Refresh while a refresh is pending", () => {
    renderCard({ refreshState: "pending" });

    const button = screen.getByTestId("usage-refresh");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says when a refresh failed, keeping the report on screen", () => {
    renderCard({ refreshState: "failed" });

    expect(screen.getByTestId("usage-refresh-error").textContent).toBe(
      i18n.t("providerUsage.refreshFailed"),
    );
    expect(screen.getByTestId("usage-report-codex").textContent).toContain("Session25%");
  });

  it("keeps the freshness in the Refresh tooltip on desktop and prints it on compact screens", () => {
    renderCard();
    expect(screen.queryByTestId("usage-freshness")).toBeNull();
    cleanup();

    env.compact = true;
    renderCard();
    expect(screen.getByTestId("usage-freshness").textContent).toBe("Updated 2m ago");
  });

  it("prints the freshness on a card without a Refresh button", () => {
    renderCard({ refreshable: false, compact: true });

    expect(screen.queryByTestId("usage-refresh")).toBeNull();
    expect(screen.getByTestId("usage-freshness").textContent).toBe("Updated 2m ago");
  });

  it("explains a rejected login and shows no figures the daemon did not report", () => {
    renderCard({
      refreshable: false,
      entry: {
        ...entry,
        report: {
          status: "unavailable",
          problem: { kind: "rejected", status: 401, refreshedBy: "codex login" },
        },
      },
    });

    const card = screen.getByTestId("usage-report-codex");
    expect(card.textContent).toContain("Unavailable");
    expect(screen.getByTestId("usage-login-error").textContent).toContain(
      "Login rejected (HTTP 401)",
    );
    expect(screen.getByTestId("usage-login-error").textContent).toContain("codex login");
    expect(card.textContent).not.toContain("%");
    expect(screen.getByTestId("usage-freshness").textContent).toBe(
      i18n.t("providerUsage.noSuccessfulUpdate"),
    );
  });

  it("keeps the last successful figures under an error, marked as last updated", () => {
    renderCard({
      refreshable: false,
      entry: {
        ...entry,
        report: { status: "error", error: "Quota endpoint timed out" },
        lastSuccessful: {
          fetchedAt: "2026-10-10T11:00:00Z",
          report: {
            status: "available",
            windows: [
              {
                id: "primary",
                label: "Session",
                usedPct: 40,
                resetsAt: "2026-10-10T11:30:00Z",
              },
            ],
          },
        },
      },
    });

    const card = screen.getByTestId("usage-report-codex");
    expect(card.textContent).toContain("Error");
    expect(screen.getByTestId("usage-login-error").textContent).toBe("Quota endpoint timed out");
    expect(card.textContent).toContain("Session40%");
    expect(screen.getByTestId("usage-freshness").textContent).toBe("Last updated 2m ago");
  });

  it("lists each harness's login problem on its own line", () => {
    renderCard({
      entry: {
        ...entry,
        report: { status: "unavailable", problem: { kind: "no_quota", detail: "" } },
        loginErrors: [
          { harness: "Claude Code", report: { status: "error", error: "keychain locked" } },
          {
            harness: "OpenCode",
            report: { status: "unavailable", problem: { kind: "rejected", status: 403 } },
          },
        ],
      },
    });

    const lines = screen.getByTestId("usage-login-error").textContent?.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines?.[0]).toBe("Claude Code: keychain locked");
    expect(lines?.[1]).toContain("OpenCode: Login rejected (HTTP 403)");
  });

  it("lists balances and provider details, translating Ait's built-in labels", async () => {
    await i18n.changeLanguage("zh-CN");
    const { container } = renderCard({
      entry: {
        id: "deepseek",
        sourceId: "deepseek",
        sourceLabel: "DeepSeek",
        account: {},
        fetchedAt: entry.fetchedAt,
        icon: "<svg/>",
        report: {
          status: "available",
          windows: [],
          balances: [
            { id: "total", label: "DeepSeek total balance", remaining: 12.01, unit: "cny" },
            { id: "spend", label: "Monthly spend", used: 30, limit: 120, unit: "usd" },
          ],
          details: [{ id: "api", label: "DeepSeek API calls", value: "Balance available" }],
        },
      },
    });
    await act(async () => {});

    const card = screen.getByTestId("usage-report-deepseek");
    expect(card.textContent).toContain("DeepSeek 总余额");
    expect(card.textContent).toContain("剩余 ¥12.01");
    expect(card.textContent).toContain("Monthly spend");
    expect(card.textContent).toContain("US$30.00 / US$120.00");
    expect(card.textContent).toContain("DeepSeek API 调用");
    expect(card.textContent).toContain("余额充足");
    // Only the balance with a limit has a share to draw.
    expect(fillWidths(container)).toEqual(["25%"]);
    expect(screen.queryByTestId("usage-account")).toBeNull();
    // The source ships its own icon, so the provider catalog is not asked for one.
    expect(env.providerIcons).toEqual([]);
    await i18n.changeLanguage("en");
  });
});
