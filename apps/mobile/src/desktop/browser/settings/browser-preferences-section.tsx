import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import { isSearchTemplate } from "../address-input";
import { ENGINE_CHOICES, searchEngineLabel, useBrowserPreferences } from "../preferences";

/** Workspace browser preferences kept on this device. */
export function BrowserPreferencesSection() {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const { engine, setEngine, customSearchUrl, setCustomSearchUrl, showCursor, setShowCursor } =
    useBrowserPreferences();
  const [draft, setDraft] = useState(customSearchUrl);
  const [invalid, setInvalid] = useState(false);
  const engineOptions = useMemo(
    () => ENGINE_CHOICES.map((value) => ({ value, label: searchEngineLabel(value, t) })),
    [t],
  );

  const handleEngineChange = useCallback(
    (value: (typeof ENGINE_CHOICES)[number]) => {
      setEngine(value);
      setDraft(customSearchUrl);
      setInvalid(false);
    },
    [customSearchUrl, setEngine],
  );
  const handleDraftChange = useCallback((value: string) => {
    setDraft(value);
    setInvalid((wasInvalid) => wasInvalid && !isSearchTemplate(value) && value.trim() !== "");
  }, []);
  // A blank value is saved so the engine falls back to Bing; anything else must be a template.
  const commitDraft = useCallback(() => {
    const value = draft.trim();
    if (value !== "" && !isSearchTemplate(value)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(value);
    if (value !== customSearchUrl) setCustomSearchUrl(value);
  }, [customSearchUrl, draft, setCustomSearchUrl]);

  return (
    <SettingsSection title={t("settings.general.browser.title")}>
      <SettingsCard>
        <SettingsSelect
          label={t("settings.general.browser.searchEngine")}
          value={engine}
          options={engineOptions}
          onValueChange={handleEngineChange}
        />
        {engine === "Custom" ? (
          <SettingsRow
            label={t("settings.general.browser.customUrl")}
            hint={t("settings.general.browser.customUrlHint")}
            error={invalid ? t("settings.general.browser.customUrlError") : null}
          >
            <TextInput
              initialValue={draft}
              onChangeText={handleDraftChange}
              onBlur={commitDraft}
              onSubmitEditing={commitDraft}
              autoCapitalize="none"
              autoCorrect={false}
              inputMode="url"
              placeholder="https://duckduckgo.com/?q=%s"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.customUrlInput}
              accessibilityLabel={t("settings.general.browser.customUrl")}
            />
          </SettingsRow>
        ) : null}
        <SettingsSwitch
          label={t("settings.general.browser.showAgentCursor")}
          value={showCursor}
          onValueChange={setShowCursor}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  customUrlInput: {
    width: 320,
    maxWidth: "100%",
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
}));
