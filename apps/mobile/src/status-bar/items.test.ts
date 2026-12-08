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
} from "./items";

function depsWith(stored?: unknown) {
  return {
    storage: createInMemoryKeyValueStorage(
      stored === undefined ? {} : { [APP_SETTINGS_KEY]: JSON.stringify(stored) },
    ),
  };
}

describe("status bar items", () => {
  it("shows every item by default except network, session cost and app version", () => {
    const hidden = STATUS_BAR_ITEMS.filter((item) => !DEFAULT_STATUS_BAR_ITEMS[item]);

    expect(hidden).toEqual(["network", "sessionCost", "appVersion"]);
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
