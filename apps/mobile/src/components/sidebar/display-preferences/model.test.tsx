// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CHECKS_DISPLAY } from "./checks-display";
import {
  useSidebarDisplayPreferences,
  useSidebarMetaPreferences,
  useSidebarRowItems,
} from "./model";
import { DEFAULT_SIDEBAR_ROW_ITEMS } from "./row-items";

const settings = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: settings.current, updateSettings: settings.updateSettings }),
}));

beforeEach(() => {
  settings.current = {
    workspaceTitleSource: "branch",
    sidebarWorkspaceTrailing: "diff",
    sidebarRowItems: { ...DEFAULT_SIDEBAR_ROW_ITEMS },
    sidebarChecksDisplay: DEFAULT_SIDEBAR_CHECKS_DISPLAY,
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useSidebarDisplayPreferences", () => {
  it("writes each synced preference back to the app settings", () => {
    const { result } = renderHook(() => useSidebarDisplayPreferences());
    const [item] = Object.keys(
      DEFAULT_SIDEBAR_ROW_ITEMS,
    ) as (keyof typeof DEFAULT_SIDEBAR_ROW_ITEMS)[];

    act(() => result.current.setTitleSource("title"));
    act(() => result.current.toggleRowItem(item!));
    act(() => result.current.setChecksDisplay("icon"));
    act(() => result.current.toggleTrailing("diff"));
    act(() => result.current.toggleTrailing("timestamp"));

    expect(settings.updateSettings.mock.calls.map(([patch]) => patch)).toEqual([
      { workspaceTitleSource: "title" },
      {
        sidebarRowItems: {
          ...DEFAULT_SIDEBAR_ROW_ITEMS,
          [item!]: !DEFAULT_SIDEBAR_ROW_ITEMS[item!],
        },
      },
      { sidebarChecksDisplay: "icon" },
      // Picking the choice already showing clears the slot.
      { sidebarWorkspaceTrailing: "none" },
      { sidebarWorkspaceTrailing: "timestamp" },
    ]);
  });
});

describe("row preference readers", () => {
  it("fall back to the defaults before settings have loaded", () => {
    settings.current = {};

    expect(renderHook(() => useSidebarRowItems()).result.current).toBe(DEFAULT_SIDEBAR_ROW_ITEMS);
    expect(renderHook(() => useSidebarMetaPreferences()).result.current).toEqual({
      rowItems: DEFAULT_SIDEBAR_ROW_ITEMS,
      checksDisplay: DEFAULT_SIDEBAR_CHECKS_DISPLAY,
    });
  });

  it("read the stored choices once they exist", () => {
    const rowItems = { ...DEFAULT_SIDEBAR_ROW_ITEMS };
    settings.current = { sidebarRowItems: rowItems, sidebarChecksDisplay: "none" };

    expect(renderHook(() => useSidebarRowItems()).result.current).toBe(rowItems);
    expect(renderHook(() => useSidebarMetaPreferences()).result.current).toEqual({
      rowItems,
      checksDisplay: "none",
    });
  });
});
