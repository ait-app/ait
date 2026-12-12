import type { ManagedMcpAction, ManagedMcpServer } from "@ait/protocol/messages";
import { ArrowLeft, ExternalLink, Plus } from "lucide-react-native";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { openExternalUrl } from "@/utils/open-external-url";
import { availableName, pluginConfig, type Plugin } from "./catalog";
import { isValidMcpName } from "./config";
import { PluginIcon } from "./plugin-icon";
import { manualScope, McpScopePicker } from "./scope";
import { styles } from "./shared";

export function PluginInstall({
  plugin,
  serverId,
  servers,
  onCancel,
  onSubmit,
  busy,
  error,
}: {
  plugin: Plugin;
  serverId: string;
  servers: ManagedMcpServer[];
  onCancel: () => void;
  onSubmit: (action: ManagedMcpAction) => void;
  busy: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState(manualScope);
  const [credential, setCredential] = useState("");
  const suggestion = availableName(
    plugin.name,
    servers.map((server) => server.name),
  );
  const [name, setName] = useState(suggestion);
  const trimmed = name.trim();
  const nameError = servers.some((item) => item.name.toLowerCase() === trimmed.toLowerCase())
    ? t("settings.mcp.conflict")
    : trimmed && !isValidMcpName(trimmed)
      ? t("settings.mcp.invalidName")
      : null;
  const { config } = plugin;
  const local = config.type === "stdio";
  const hint = local ? "localHint" : plugin.id === "figma" ? "figmaHint" : "remoteHint";
  const label = plugin.credential?.optional
    ? t("settings.mcp.market.optionalKey")
    : plugin.id === "github" || plugin.id === "sentry"
      ? t("settings.mcp.market.token")
      : t("settings.mcp.market.apiKey");
  const invalid =
    !trimmed ||
    Boolean(nameError) ||
    Boolean(plugin.credential && !plugin.credential.optional && !credential.trim()) ||
    (scope.mode === "only" && !scope.projectIds.length);
  return (
    <>
      <View style={detail.back}>
        <Button
          variant="ghost"
          leftIcon={ArrowLeft}
          size="sm"
          onPress={onCancel}
          disabled={busy}
          testID="mcp-market-back"
        >
          {t("settings.mcp.market.back")}
        </Button>
      </View>
      <View style={detail.hero}>
        <PluginIcon id={plugin.id} size={56} />
        <View style={detail.brand}>
          <Text style={detail.title}>{plugin.label}</Text>
          <Text style={settingsStyles.rowHint}>{plugin.publisher}</Text>
        </View>
        <Button
          variant="outline"
          size="sm"
          leftIcon={ExternalLink}
          onPress={() => void openExternalUrl(plugin.docs)}
        >
          {t("settings.mcp.market.docs")}
        </Button>
      </View>
      <Text style={detail.description}>{t(`settings.mcp.market.descriptions.${plugin.id}`)}</Text>
      <SettingsSection title={t("settings.mcp.market.details")}>
        <View style={[settingsStyles.panel, detail.connection]}>
          <Text selectable style={detail.endpoint}>
            {local ? [config.command, ...(config.args ?? [])].join(" ") : config.url}
          </Text>
          <Text style={settingsStyles.rowHint}>{t(`settings.mcp.market.${hint}`)}</Text>
        </View>
        {suggestion !== plugin.name || name !== plugin.name || nameError ? (
          <Field
            label={t("settings.mcp.market.customName")}
            error={nameError}
            hint={suggestion !== plugin.name ? t("settings.mcp.market.aliasHint") : undefined}
          >
            <FormTextInput
              accessibilityLabel={t("settings.mcp.market.customName")}
              autoCapitalize="none"
              autoCorrect={false}
              initialValue={name}
              onChangeText={setName}
              testID="mcp-plugin-name"
            />
          </Field>
        ) : null}
        {plugin.credential ? (
          <Field label={label}>
            <FormTextInput
              accessibilityLabel={label}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              initialValue=""
              secureTextEntry
              onChangeText={setCredential}
              placeholder={local ? plugin.credential.key : label}
              testID="mcp-plugin-credential"
            />
          </Field>
        ) : null}
      </SettingsSection>
      <McpScopePicker serverId={serverId} scope={scope} onChange={setScope} />
      {scope.mode === "manual" ? (
        <Text style={detail.hint}>{t("settings.mcp.market.installHint")}</Text>
      ) : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button
          variant="default"
          leftIcon={Plus}
          testID="mcp-install"
          loading={busy}
          disabled={invalid}
          onPress={() => {
            if (!invalid)
              onSubmit({
                action: "save",
                pluginId: plugin.id,
                name: trimmed,
                scope,
                config: pluginConfig(plugin, credential),
              });
          }}
        >
          {t("settings.mcp.market.install")}
        </Button>
        <Button variant="outline" disabled={busy} onPress={onCancel}>
          {t("common.actions.cancel")}
        </Button>
      </View>
    </>
  );
}

const detail = StyleSheet.create((theme) => ({
  back: { alignSelf: "flex-start", marginBottom: theme.spacing[6] },
  hero: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: theme.spacing[3] },
  brand: { flexGrow: 1, flexShrink: 1 },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.semibold,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[3],
    marginBottom: theme.spacing[6],
  },
  connection: { padding: theme.spacing[3], gap: theme.spacing[1] },
  endpoint: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    marginTop: -theme.spacing[4],
    marginBottom: theme.spacing[6],
  },
}));
