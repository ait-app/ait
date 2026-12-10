import AsyncStorage from "@react-native-async-storage/async-storage";
import type { TFunction } from "i18next";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { isSearchTemplate, SEARCH_ENGINES, SEARCH_TEMPLATES } from "./address-input";

export const ENGINE_CHOICES = [...SEARCH_ENGINES, "Custom"] as const;
export type EngineChoice = (typeof ENGINE_CHOICES)[number];

const schema = z.strictObject({
  engine: z.enum(ENGINE_CHOICES),
  customSearchUrl: z.string(),
  showCursor: z.boolean(),
});

/** Engine names are brands; only Baidu (百度) and Custom have localized names. */
export function searchEngineLabel(engine: EngineChoice, t: TFunction): string {
  if (engine === "Baidu") return t("settings.general.browser.baidu");
  if (engine === "Custom") return t("settings.general.browser.custom");
  return engine;
}

/** The search URL for the chosen engine; an unusable custom URL falls back to Bing. */
export function searchTemplateFor({
  engine,
  customSearchUrl,
}: {
  engine: EngineChoice;
  customSearchUrl: string;
}): string {
  if (engine !== "Custom") return SEARCH_TEMPLATES[engine];
  return isSearchTemplate(customSearchUrl) ? customSearchUrl.trim() : SEARCH_TEMPLATES.Bing;
}

interface BrowserPreferences extends z.infer<typeof schema> {
  setEngine(engine: EngineChoice): void;
  setCustomSearchUrl(url: string): void;
  setShowCursor(enabled: boolean): void;
}

export const useBrowserPreferences = create<BrowserPreferences>()(
  persist(
    (set) => ({
      engine: "Bing",
      customSearchUrl: "",
      showCursor: true,
      setEngine: (engine) => set({ engine }),
      setCustomSearchUrl: (customSearchUrl) => set({ customSearchUrl }),
      setShowCursor: (showCursor) => set({ showCursor }),
    }),
    {
      name: "workspace-browser-preferences",
      storage: createValidatedPersistStorage(AsyncStorage, schema),
      partialize: ({ engine, customSearchUrl, showCursor }) => ({
        engine,
        customSearchUrl,
        showCursor,
      }),
    },
  ),
);
