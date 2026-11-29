// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarNavPreference } from "./model";
import { useSidebarNavItems } from "./use-sidebar-nav-items";

interface Settings {
  sidebarNavItems: SidebarNavPreference[];
  theme: string;
  experimentalFeatures?: boolean;
}

const h = vi.hoisted(() => ({
  settings: { current: { sidebarNavItems: [], theme: "dark" } as unknown },
  listeners: new Set<() => void>(),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: useSyncExternalStore(
      (listener) => {
        h.listeners.add(listener);
        return () => h.listeners.delete(listener);
      },
      () => h.settings.current as Settings,
    ),
    updateSettings: async (update: (current: Settings) => Partial<Settings>) => {
      const current = h.settings.current as Settings;
      h.settings.current = { ...current, ...update(current) };
      h.listeners.forEach((listener) => listener());
    },
  }),
}));

const stored = () => (h.settings.current as Settings).sidebarNavItems;
const order = (items: { key: string }[]) => items.map((item) => item.key);

beforeEach(() => {
  h.settings.current = { sidebarNavItems: [], theme: "dark" };
});

afterEach(cleanup);

describe("useSidebarNavItems", () => {
  it("lists every built-in item, visible, in the default order", () => {
    const { result } = renderHook(() => useSidebarNavItems());

    expect(order(result.current.items)).toEqual([
      "new-workspace",
      "tasks",
      "history",
      "search",
      "shared",
      "schedules",
    ]);
    expect(result.current.items.every((item) => item.visible)).toBe(true);
  });

  it("lists Bots last once experimental features are on, and can hide it", () => {
    h.settings.current = { sidebarNavItems: [], theme: "dark", experimentalFeatures: true };
    const { result } = renderHook(() => useSidebarNavItems());

    expect(order(result.current.items).at(-1)).toBe("bots");

    act(() => result.current.setVisible("bots", false));
    expect(result.current.items.at(-1)).toMatchObject({ key: "bots", visible: false });
    expect(stored()).toContainEqual({ key: "bots", visible: false });
  });

  it("puts saved items first in their saved order and keeps hidden ones listed", () => {
    h.settings.current = {
      sidebarNavItems: [
        { key: "search", visible: false },
        { key: "tasks", visible: true },
      ],
      theme: "dark",
    };
    const { result } = renderHook(() => useSidebarNavItems());

    expect(order(result.current.items).slice(0, 3)).toEqual(["search", "tasks", "new-workspace"]);
    expect(result.current.items[0]).toMatchObject({ key: "search", visible: false });
  });

  it("hides and shows an item, persisting only the navigation preference", () => {
    const { result } = renderHook(() => useSidebarNavItems());

    act(() => result.current.setVisible("history", false));
    expect(result.current.items.find((item) => item.key === "history")!.visible).toBe(false);
    expect(stored()).toContainEqual({ key: "history", visible: false });
    expect((h.settings.current as Settings).theme).toBe("dark");

    act(() => result.current.setVisible("history", true));
    expect(result.current.items.find((item) => item.key === "history")!.visible).toBe(true);
  });

  it("moves an item up and down and stops at the ends", () => {
    const { result } = renderHook(() => useSidebarNavItems());

    act(() => result.current.move("tasks", "up"));
    expect(order(result.current.items).slice(0, 2)).toEqual(["tasks", "new-workspace"]);

    act(() => result.current.move("tasks", "up"));
    expect(order(result.current.items).slice(0, 2)).toEqual(["tasks", "new-workspace"]);

    act(() => result.current.move("tasks", "down"));
    expect(order(result.current.items).slice(0, 2)).toEqual(["new-workspace", "tasks"]);

    act(() => result.current.move("schedules", "down"));
    expect(order(result.current.items).at(-1)).toBe("schedules");
  });

  it("applies back-to-back changes to the latest saved state, not the rendered one", () => {
    const { result } = renderHook(() => useSidebarNavItems());
    const { setVisible, move } = result.current;

    act(() => {
      setVisible("search", false);
      move("search", "up");
    });

    expect(order(result.current.items).slice(2, 4)).toEqual(["search", "history"]);
    expect(result.current.items.find((item) => item.key === "search")!.visible).toBe(false);
  });
});
