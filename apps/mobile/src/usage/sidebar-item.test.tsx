/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DEFAULT_USAGE_PREFERENCES, type UsagePreferences } from "./preferences";
import { UsageSidebarItem } from "./sidebar-item";
import type { UsageReportEntry } from "./types";

const state = vi.hoisted(() => ({
  reports: [] as unknown[],
  reportsHostIds: [] as (string | null)[],
  hostId: null as string | null,
  settingsHostId: null as string | null,
  usage: undefined as unknown,
  providerIcons: [] as string[],
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { usage: state.usage }, updateSettings: async () => {} }),
}));
vi.mock("./hosts", () => ({
  useUsageHostId: () => state.hostId,
  useUsageSettingsHostId: () => state.settingsHostId,
}));
vi.mock("./queries", () => ({
  useUsageHostReports: (serverId: string | null) => {
    state.reportsHostIds.push(serverId);
    return state.reports;
  },
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (sourceId: string) => {
    state.providerIcons.push(sourceId);
    return () => <span data-testid={`provider-icon-${sourceId}`} />;
  },
}));

function report(
  id: string,
  windows: { id: string; label: string; shortLabel?: string; usedPct: number }[],
  extra: Partial<UsageReportEntry> = {},
): UsageReportEntry {
  return {
    id,
    sourceId: id,
    sourceLabel: id === "claude" ? "Claude" : "Codex",
    account: {},
    fetchedAt: "2026-11-11T11:58:00Z",
    report: { status: "available", windows },
    ...extra,
  };
}

const CLAUDE = report("claude", [
  { id: "session", label: "Session", shortLabel: "5h", usedPct: 31 },
  { id: "week", label: "Weekly", shortLabel: "7d", usedPct: 64 },
]);
const CODEX = report("codex", [{ id: "primary", label: "Primary", shortLabel: "", usedPct: 8 }]);

function setPreferences(preferences: Partial<UsagePreferences>) {
  state.usage = { ...DEFAULT_USAGE_PREFERENCES, ...preferences };
}

/** Reports a layout to a react-native-web view, as its resize observer would. */
function fireLayout(node: Element | null | undefined, width: number) {
  const handler = (node as unknown as Record<string, unknown> | null)?.__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The node has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 20 } } }));
}

/**
 * Sizes the visible line and the two off-screen copies that measure it: with short labels, and
 * with percents alone.
 */
function measure(widths: { available: number; labels: number; percents: number }) {
  const trigger = screen.getByTestId("sidebar-usage");
  const [line, measuring] = [...trigger.children];
  const [labels, percents] = [...measuring.children];
  fireLayout(line, widths.available);
  fireLayout(labels, widths.labels);
  fireLayout(percents, widths.percents);
}

function shownWindows(): (string | null)[] {
  return screen.getAllByTestId("sidebar-usage-pinned-window").map((node) => node.textContent);
}

/** Meters in the visible line: each fill is sized as a percent of its track. */
function meterWidths(): string[] {
  const line = screen.getByTestId("sidebar-usage").firstElementChild;
  return [...(line?.querySelectorAll<HTMLElement>("div") ?? [])]
    .filter((node) => node.style.width.endsWith("%") && node.style.height === "100%")
    .map((node) => node.style.width);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  state.reports = [CLAUDE, CODEX];
  state.reportsHostIds = [];
  state.providerIcons = [];
  state.hostId = "laptop";
  state.settingsHostId = "laptop";
  setPreferences({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("UsageSidebarItem", () => {
  it("summarizes the usage host's pinned windows under each source, with short labels", () => {
    setPreferences({
      pins: [
        { sourceId: "claude", windowId: "session" },
        { sourceId: "claude", windowId: "week" },
        { sourceId: "codex", windowId: "primary" },
      ],
    });
    render(<UsageSidebarItem />);

    expect(state.reportsHostIds).toContain("laptop");
    expect(screen.getAllByTestId("sidebar-usage-source")).toHaveLength(2);
    // A window without a short label shows its percent alone.
    expect(shownWindows()).toEqual(["31% 5h", "64% 7d", "8%"]);
    const trigger = screen.getByTestId("sidebar-usage");
    expect(trigger.getAttribute("role")).toBe("button");
    expect(trigger.getAttribute("aria-label")).toBe(
      "Usage: Claude Session 31% used, Claude Weekly 64% used, Codex Primary 8% used",
    );
    expect(state.providerIcons).toEqual(expect.arrayContaining(["claude", "codex"]));
  });

  it("reads the summary as what is left when the device prefers remaining", () => {
    setPreferences({ displayAs: "remaining", pins: [{ sourceId: "claude", windowId: "session" }] });
    render(<UsageSidebarItem />);

    expect(shownWindows()).toEqual(["69% 5h"]);
    expect(screen.getByTestId("sidebar-usage").getAttribute("aria-label")).toBe(
      "Usage: Claude Session 69% left",
    );
  });

  it("is hidden once every window is unpinned, and while the host has no reports", () => {
    setPreferences({ pins: [] });
    expect(render(<UsageSidebarItem />).container.innerHTML).toBe("");
    cleanup();

    setPreferences({});
    state.reports = [];
    expect(render(<UsageSidebarItem />).container.innerHTML).toBe("");
  });

  it("leaves out a source whose report is unavailable", () => {
    state.reports = [
      CLAUDE,
      {
        ...CODEX,
        report: { status: "unavailable", problem: { kind: "rejected", status: 401 } },
      },
    ];
    setPreferences({
      pins: [
        { sourceId: "claude", windowId: "session" },
        { sourceId: "codex", windowId: "primary" },
      ],
    });
    render(<UsageSidebarItem />);

    expect(screen.getAllByTestId("sidebar-usage-source")).toHaveLength(1);
    expect(shownWindows()).toEqual(["31% 5h"]);
  });

  it("uses the source's own icon when its report ships one", () => {
    state.reports = [{ ...CLAUDE, icon: "<svg/>" }];
    setPreferences({ pins: [{ sourceId: "claude", windowId: "session" }] });
    render(<UsageSidebarItem />);

    expect(shownWindows()).toEqual(["31% 5h"]);
    expect(state.providerIcons).toEqual([]);
  });

  describe("fitting the line", () => {
    beforeEach(() => {
      setPreferences({
        pins: [
          { sourceId: "claude", windowId: "session" },
          { sourceId: "claude", windowId: "week" },
        ],
      });
    });

    it("adds a meter per window when the row has room for them", () => {
      render(<UsageSidebarItem />);
      expect(meterWidths()).toEqual([]);

      // Two windows need 2 × (16 + 4) beside the 120 the labelled line takes.
      measure({ available: 160, labels: 120, percents: 80 });

      expect(meterWidths()).toEqual(["31%", "64%"]);
      expect(shownWindows()).toEqual(["31% 5h", "64% 7d"]);
    });

    it("keeps the labels without meters when only the labelled line fits", () => {
      render(<UsageSidebarItem />);

      measure({ available: 159, labels: 120, percents: 80 });

      expect(meterWidths()).toEqual([]);
      expect(shownWindows()).toEqual(["31% 5h", "64% 7d"]);
    });

    it("falls back to percents alone on a row too narrow for the labels", () => {
      render(<UsageSidebarItem />);

      measure({ available: 100, labels: 120, percents: 80 });

      expect(meterWidths()).toEqual([]);
      expect(shownWindows()).toEqual(["31%", "64%"]);
      // The accessible name still says what each percent is.
      expect(screen.getByTestId("sidebar-usage").getAttribute("aria-label")).toContain(
        "Claude Weekly 64% used",
      );
    });

    it("hides the measuring copies from assistive technology", () => {
      render(<UsageSidebarItem />);

      const measuring = screen.getByTestId("sidebar-usage").children[1];
      expect(measuring.getAttribute("aria-hidden")).toBe("true");
      // The copies carry no test IDs, so only the visible line's windows are found.
      expect(screen.getAllByTestId("sidebar-usage-pinned-window")).toHaveLength(2);
      expect(measuring.textContent).toBe("31% 5h64% 7d31%64%");
    });
  });

  describe("opening Usage", () => {
    beforeEach(() => {
      setPreferences({ pins: [{ sourceId: "claude", windowId: "session" }] });
    });

    it("opens the Usage page of the host the summary reads, closing the sidebar first", () => {
      const order: string[] = [];
      const onBeforeNavigate = vi.fn(() => order.push("close"));
      vi.mocked(router.push).mockImplementation(() => {
        order.push("push");
      });
      state.settingsHostId = "my laptop";
      render(<UsageSidebarItem onBeforeNavigate={onBeforeNavigate} />);

      fireEvent.click(screen.getByTestId("sidebar-usage"));

      expect(router.push).toHaveBeenCalledExactlyOnceWith("/settings/hosts/my%20laptop/usage");
      expect(order).toEqual(["close", "push"]);
    });

    it("opens Settings itself while there is no host to open", () => {
      state.settingsHostId = null;
      render(<UsageSidebarItem />);

      fireEvent.click(screen.getByTestId("sidebar-usage"));

      expect(router.push).toHaveBeenCalledExactlyOnceWith("/settings");
    });
  });

  it("highlights the row while it is hovered", () => {
    setPreferences({ pins: [{ sourceId: "claude", windowId: "session" }] });
    render(<UsageSidebarItem />);
    const trigger = screen.getByTestId("sidebar-usage");
    const resting = trigger.style.backgroundColor;

    act(() => {
      trigger.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    });
    expect(trigger.style.backgroundColor).not.toBe(resting);

    act(() => {
      trigger.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    });
    expect(trigger.style.backgroundColor).toBe(resting);
  });
});
