import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { SEARCH_ENGINES } from "../address-input";
import { searchEngineLabel, useBrowserPreferences } from "../preferences";

/** Workspace browser preferences kept on this device. */
export function BrowserPreferencesSection() {
  const { t } = useTranslation();
  const { engine, setEngine, showCursor, setShowCursor } = useBrowserPreferences();
  const engineOptions = useMemo(
    () => SEARCH_ENGINES.map((value) => ({ value, label: searchEngineLabel(value, t) })),
    [t],
  );
  return (
    <SettingsSection title={t("settings.general.browser.title")}>
      <SettingsCard>
        <SettingsSelect
          label={t("workspace.browser.controls.searchEngine")}
          value={engine}
          options={engineOptions}
          onValueChange={setEngine}
        />
        <SettingsSwitch
          label={t("workspace.browser.controls.showAgentCursor")}
          value={showCursor}
          onValueChange={setShowCursor}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
