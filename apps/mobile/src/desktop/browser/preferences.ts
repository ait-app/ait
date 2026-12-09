import AsyncStorage from "@react-native-async-storage/async-storage";
import type { TFunction } from "i18next";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { SEARCH_ENGINES, type SearchEngine } from "./address-input";

const schema = z.strictObject({ engine: z.enum(SEARCH_ENGINES), showCursor: z.boolean() });

/** Engine names are brands; only Baidu has a localized name (百度). */
export function searchEngineLabel(engine: SearchEngine, t: TFunction): string {
  return engine === "Baidu" ? t("workspace.browser.controls.baidu") : engine;
}

interface BrowserPreferences extends z.infer<typeof schema> {
  setEngine(engine: SearchEngine): void;
  setShowCursor(enabled: boolean): void;
}

export const useBrowserPreferences = create<BrowserPreferences>()(
  persist(
    (set) => ({
      engine: "Bing",
      showCursor: true,
      setEngine: (engine) => set({ engine }),
      setShowCursor: (showCursor) => set({ showCursor }),
    }),
    {
      name: "workspace-browser-preferences",
      storage: createValidatedPersistStorage(AsyncStorage, schema),
      partialize: ({ engine, showCursor }) => ({ engine, showCursor }),
    },
  ),
);
