import type { ManagedMcpScope } from "@ait/protocol/messages";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { mcpProjectDefault } from "@/hooks/use-mcp-servers";
import { useProjects } from "@/hooks/use-projects";
import { settingsStyles } from "@/styles/settings";
import { styles } from "./shared";

export const manualScope: ManagedMcpScope = { mode: "manual", projectIds: [] };

export function McpScopePicker({
  serverId,
  scope,
  onChange,
}: {
  serverId: string;
  scope: ManagedMcpScope;
  onChange: (scope: ManagedMcpScope) => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("settings.mcp.scope")}>
      <View style={styles.actions}>
        {(["manual", "only", "all"] as const).map((mode) => (
          <Button
            key={mode}
            size="sm"
            variant={scope.mode === mode ? "default" : "outline"}
            accessibilityState={{ selected: scope.mode === mode }}
            onPress={() => {
              if (scope.mode !== mode) onChange({ mode, projectIds: [] });
            }}
          >
            {t(`settings.mcp.${mode}`)}
          </Button>
        ))}
      </View>
      {scope.mode !== "manual" ? (
        <ProjectChoices serverId={serverId} scope={scope} onChange={onChange} />
      ) : null}
    </SettingsSection>
  );
}

function ProjectChoices({
  serverId,
  scope,
  onChange,
}: {
  serverId: string;
  scope: ManagedMcpScope;
  onChange: (scope: ManagedMcpScope) => void;
}) {
  const { t } = useTranslation();
  const { projects, isLoading, hostErrors } = useProjects();
  const hosts = projects.flatMap((project) =>
    project.hosts.filter((host) => host.serverId === serverId),
  );

  const error = hostErrors.find((host) => host.serverId === serverId);
  return (
    <View style={settingsStyles.card}>
      {error ? <Text style={settingsStyles.rowError}>{error.message}</Text> : null}
      {hosts.length === 0 ? (
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowHint}>
            {isLoading ? t("common.states.loading") : t("sidebar.project.empty.title")}
          </Text>
        </View>
      ) : null}
      {hosts.map(({ projectId, projectName, repoRoot }, index) => (
        <View key={projectId} style={[settingsStyles.row, index > 0 && settingsStyles.rowBorder]}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{projectName}</Text>
            <Text style={settingsStyles.rowHint} numberOfLines={1} ellipsizeMode="middle">
              {repoRoot}
            </Text>
          </View>
          <Switch
            value={mcpProjectDefault(scope, projectId)}
            accessibilityLabel={projectName}
            onValueChange={(enabled) => onChange(projectScope(scope, projectId, enabled))}
          />
        </View>
      ))}
    </View>
  );
}

export function projectScope(
  scope: ManagedMcpScope,
  projectId: string,
  enabled: boolean,
): ManagedMcpScope {
  const mode = scope.mode === "all" ? "all" : "only";
  const ids = new Set(scope.projectIds);
  if (enabled === (mode === "only")) ids.add(projectId);
  else ids.delete(projectId);
  return { mode, projectIds: [...ids] };
}
