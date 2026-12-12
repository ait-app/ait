import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Switch } from "@/components/ui/switch";
import { mcpProjectDefault } from "@/hooks/use-mcp-servers";
import { settingsStyles } from "@/styles/settings";
import { manualScope, projectScope } from "./scope";
import { useMcpSettings } from "./shared";

/** Host defaults take effect separately from this project's tracked ait.json. */
export function ProjectMcpServers({
  serverId,
  projectId,
}: {
  serverId: string;
  projectId: string;
}) {
  const { t } = useTranslation();
  const { query, pending, error, run } = useMcpSettings(serverId);
  const servers = query.data?.servers;
  if (!query.isEnabled || !servers?.length) return null;
  return (
    <SettingsSection title={t("settings.hostSections.mcp")} description={t("settings.mcp.scope")}>
      <View style={settingsStyles.card}>
        {servers.map(({ name, id, scope, type, endpoint }, index) => (
          <View key={id} style={[settingsStyles.row, index > 0 && settingsStyles.rowBorder]}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{name}</Text>
              <Text style={settingsStyles.rowHint}>
                {type} · {endpoint}
              </Text>
            </View>
            <Switch
              accessibilityLabel={name}
              disabled={Boolean(pending || query.error)}
              value={mcpProjectDefault(scope, projectId)}
              onValueChange={(enabled) => {
                const next = projectScope(scope, projectId, enabled);
                void run({
                  action: "save",
                  id,
                  name,
                  scope: next.mode === "only" && !next.projectIds.length ? manualScope : next,
                });
              }}
            />
          </View>
        ))}
      </View>
      {error || query.error ? (
        <Text style={settingsStyles.rowError}>{error ?? query.error?.message}</Text>
      ) : null}
    </SettingsSection>
  );
}
