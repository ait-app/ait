import { describe, expect, it } from "vitest";
import { moveSidebarNavItem, resolveSidebarNavItems, setSidebarNavItemVisible } from "./model";

describe("built-in sidebar navigation", () => {
  it("drops removed plugin entries and preserves the order and visibility of built-ins", () => {
    expect(
      resolveSidebarNavItems({
        preferences: [
          { key: "plugin:notes:inbox", visible: true },
          { key: "usage", visible: false },
          { key: "search", visible: false },
          { key: "history", visible: true },
        ],
      }).map(({ key, visible }) => ({ key, visible })),
    ).toEqual([
      { key: "search", visible: false },
      { key: "history", visible: true },
      { key: "new-workspace", visible: true },
      { key: "tasks", visible: true },
      { key: "shared", visible: true },
      { key: "schedules", visible: true },
    ]);
  });
  it("updates visibility and reorders built-ins", () => {
    const items = resolveSidebarNavItems({ preferences: [] });
    const preferences = setSidebarNavItemVisible({
      items,
      key: "search",
      visible: false,
      previous: [],
    });
    const moved = moveSidebarNavItem({
      items: resolveSidebarNavItems({ preferences }),
      key: "search",
      direction: "up",
      previous: preferences,
    });
    expect(moved.map(({ key }) => key)).toEqual([
      "new-workspace",
      "tasks",
      "search",
      "history",
      "shared",
      "schedules",
    ]);
    expect(moved.find(({ key }) => key === "search")?.visible).toBe(false);
  });

  it("persists sharing visibility and order alongside existing navigation preferences", () => {
    const previous = [{ key: "history", visible: false }];
    const preferences = setSidebarNavItemVisible({
      items: resolveSidebarNavItems({ preferences: previous }),
      key: "shared",
      visible: false,
      previous,
    });
    const moved = moveSidebarNavItem({
      items: resolveSidebarNavItems({ preferences }),
      key: "shared",
      direction: "up",
      previous: preferences,
    });

    expect(
      resolveSidebarNavItems({ preferences: moved }).map(({ key, visible }) => ({ key, visible })),
    ).toEqual([
      { key: "history", visible: false },
      { key: "new-workspace", visible: true },
      { key: "tasks", visible: true },
      { key: "shared", visible: false },
      { key: "search", visible: true },
      { key: "schedules", visible: true },
    ]);
  });

  it("offers Bots after the other built-ins only while experimental features are on", () => {
    const keys = (experimentalFeatures: boolean) =>
      resolveSidebarNavItems({ preferences: [], experimentalFeatures }).map(({ key }) => key);

    expect(keys(true).at(-1)).toBe("bots");
    expect(keys(true)).toHaveLength(keys(false).length + 1);
    expect(keys(false)).not.toContain("bots");
  });

  it("keeps the stored Bots position while experimental features are off", () => {
    const previous = [
      { key: "bots", visible: false },
      { key: "history", visible: true },
      { key: "search", visible: true },
    ];
    const moved = moveSidebarNavItem({
      items: resolveSidebarNavItems({ preferences: previous, experimentalFeatures: false }),
      key: "search",
      direction: "up",
      previous,
    });

    expect(moved.slice(0, 3)).toEqual([
      { key: "bots", visible: false },
      { key: "search", visible: true },
      { key: "history", visible: true },
    ]);
    expect(
      resolveSidebarNavItems({ preferences: moved, experimentalFeatures: true })[0],
    ).toMatchObject({ key: "bots", visible: false });
  });
});
