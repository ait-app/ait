import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { McpCellState, McpProvider, McpServer } from "@ait/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { transportLabel } from "./draft";
import { mcpProviderLabel, ProviderSwitchRow } from "./provider-switch-row";
import type { McpServersState } from "./use-mcp-servers";

/** Where one server is on, a switch per CLI. */
export function McpServerSheet({
  serverId,
  server,
  summary,
  providers,
  busy,
  onSetEnabled,
  onEdit,
  onClose,
}: {
  serverId: string;
  server: McpServer;
  /** Its type and endpoint. */
  summary: string;
  /** Ready CLIs only. */
  providers: McpProvider[];
  busy: boolean;
  onSetEnabled: McpServersState["setEnabled"];
  onEdit: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const header = useMemo<SheetHeader>(
    () => ({
      title: server.name,
      subtitle: (
        <Text style={styles.summary} numberOfLines={2}>
          {summary}
        </Text>
      ),
    }),
    [server.name, summary],
  );
  const cells = providers.flatMap((provider) => {
    const state = server.cells.find((cell) => cell.provider === provider.id)?.state;
    return state ? [{ provider, state }] : [];
  });

  /** What an off switch means here. */
  const reason = (provider: McpProvider, state: McpCellState): string | null => {
    if (state === "unsupported") {
      return server.type !== "unknown" && !provider.transports.includes(server.type)
        ? t("settings.mcp.noTransport", { type: transportLabel(server.type) })
        : t("settings.mcp.cannotCopy");
    }
    if (state === "enabled") return null;
    if (state === "disabled") return t("settings.mcp.disabled");
    return t(server.differs ? "settings.mcp.unifyFirst" : "settings.mcp.notAdded");
  };

  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={onClose}
      desktopMaxWidth={480}
      testID="mcp-server-sheet"
      footer={
        <Button
          variant={server.differs ? "default" : "secondary"}
          style={styles.edit}
          onPress={onEdit}
          disabled={busy || server.type === "unknown"}
          testID="mcp-server-edit"
        >
          {t("settings.mcp.edit")}
        </Button>
      }
    >
      {server.differs ? (
        <Alert variant="warning" description={t("settings.mcp.differs")} testID="mcp-differs" />
      ) : null}
      {server.type === "unknown" ? (
        <Text style={styles.summary}>{t("settings.mcp.unknownHint")}</Text>
      ) : null}
      <View style={settingsStyles.card}>
        {cells.map(({ provider, state }, index) => {
          const names = { name: server.name, cli: mcpProviderLabel(provider.id) };
          const hint = reason(provider, state);
          const blocked = state === "unsupported" || (state === "absent" && server.differs);
          const label = t(
            state === "absent" ? "settings.mcp.toggleAbsent" : "settings.mcp.toggle",
            names,
          );
          return (
            <ProviderSwitchRow
              key={provider.id}
              provider={provider.id}
              serverId={serverId}
              hint={hint}
              value={state === "enabled"}
              disabled={busy || blocked}
              separated={index > 0}
              accessibilityLabel={blocked ? `${label}: ${hint}` : label}
              onValueChange={(enabled) =>
                void onSetEnabled({ name: server.name, provider: provider.id, enabled })
              }
              testID={`mcp-cell-${server.name}-${provider.id}`}
            />
          );
        })}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  summary: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  edit: { flex: 1 },
}));
