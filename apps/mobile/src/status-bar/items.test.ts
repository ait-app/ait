import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { createInMemoryKeyValueStorage } from "@/hooks/use-settings/fakes";
import {
  APP_SETTINGS_KEY,
  loadAppSettingsFromStorage,
  saveAppSettings,
} from "@/hooks/use-settings/storage";
import {
  DEFAULT_STATUS_BAR_ITEMS,
  isStatusBarItemShown,
  STATUS_BAR_ITEM_GROUPS,
  STATUS_BAR_ITEMS,
  STATUS_BAR_USAGE_MODES,
} from "./items";

function depsWith(stored?: unknown) {
  return {
    storage: createInMemoryKeyValueStorage(
      stored === undefined ? {} : { [APP_SETTINGS_KEY]: JSON.stringify(stored) },
    ),
  };
}

describe("status bar items", () => {
  it("shows every item by default except network and app version", () => {
    const hidden = STATUS_BAR_ITEMS.filter((item) => !DEFAULT_STATUS_BAR_ITEMS[item]);

    expect(hidden).toEqual(["network", "appVersion"]);
  });

  it("keeps only context in the session group even with older visibility settings", async () => {
    const settings = await loadAppSettingsFromStorage(
      depsWith({ statusBarItems: { sessionCost: true, generationSpeed: true } }),
    );
    expect(STATUS_BAR_ITEM_GROUPS.find(({ group }) => group === "session")?.items).toEqual([
      "context",
    ]);
    expect(
      STATUS_BAR_ITEMS.filter((key) => isStatusBarItemShown(settings.statusBarItems, key)),
    ).not.toContain("sessionCost");
  });

  it("lists every item exactly once in the menu's groups", () => {
    expect(STATUS_BAR_ITEM_GROUPS.flatMap((group) => group.items)).toEqual([...STATUS_BAR_ITEMS]);
  });

  it("always shows the host, even when stored off", () => {
    const items = { ...DEFAULT_STATUS_BAR_ITEMS, host: false, cpu: false };

    expect(isStatusBarItemShown(items, "host")).toBe(true);
    expect(isStatusBarItemShown(items, "cpu")).toBe(false);
  });

  it("loads the defaults when nothing was stored", async () => {
    const settings = await loadAppSettingsFromStorage(depsWith());

    expect(settings.statusBarItems).toEqual(DEFAULT_STATUS_BAR_ITEMS);
    expect(settings.statusBarUsageMode).toBe("auto");
  });

  it("defaults an unknown usage mode to auto and saves the mode independently of visibility", async () => {
    const deps = depsWith({ statusBarItems: { usage: false }, statusBarUsageMode: "unknown" });
    const queryClient = new QueryClient();
    expect((await loadAppSettingsFromStorage(deps)).statusBarUsageMode).toBe("auto");
    for (const statusBarUsageMode of STATUS_BAR_USAGE_MODES) {
      await saveAppSettings({ queryClient, deps, updates: { statusBarUsageMode } });
      const reloaded = await loadAppSettingsFromStorage(deps);
      expect(reloaded.statusBarUsageMode).toBe(statusBarUsageMode);
      expect(reloaded.statusBarItems.usage).toBe(false);
    }
  });

  it("keeps each valid stored choice and repairs a broken one on its own", async () => {
    const settings = await loadAppSettingsFromStorage(
      depsWith({ statusBarItems: { disk: false, network: true, usage: "yes" } }),
    );

    expect(settings.statusBarItems).toMatchObject({
      ...DEFAULT_STATUS_BAR_ITEMS,
      disk: false,
      network: true,
      usage: DEFAULT_STATUS_BAR_ITEMS.usage,
    });
  });

  it("falls back to the defaults for a record that is not an object", async () => {
    const settings = await loadAppSettingsFromStorage(depsWith({ statusBarItems: "all" }));

    expect(settings.statusBarItems).toEqual(DEFAULT_STATUS_BAR_ITEMS);
  });

  it("persists a toggle and keeps items a newer build stored", async () => {
    const deps = depsWith({ statusBarItems: { futureItem: true } });
    const queryClient = new QueryClient();

    await saveAppSettings({
      queryClient,
      deps,
      updates: { statusBarItems: { ...DEFAULT_STATUS_BAR_ITEMS, tasks: false } },
    });

    expect((await loadAppSettingsFromStorage(deps)).statusBarItems.tasks).toBe(false);
    const stored = JSON.parse(deps.storage.entries.get(APP_SETTINGS_KEY) ?? "null");
    expect(stored.statusBarItems).toMatchObject({ tasks: false, futureItem: true });
  });
});
