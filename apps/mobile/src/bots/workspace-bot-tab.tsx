import React from "react";
import { type LayoutChangeEvent, Text, View } from "react-native";
import { BotSettingsSection } from "./bot-settings-section";
import { useTranslation } from "react-i18next";
import { Settings } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { PaneContentToolbar } from "@/components/ui/pane-content-toolbar";
import { canManageBackgroundTasks } from "@/hosts/background-task-access";
import { BotChat } from "./bot-chat";
import { BotSettings } from "./bot-settings";
import { BotSetup } from "./bot-setup";
import { BotLoadingSpinner } from "./loading";
import { useWorkspaceBot } from "./queries";
import { botStyles as styles } from "./styles";

interface WorkspaceBotProps {
  serverId: string;
  workspaceId: string;
  cwd: string;
  interactive: boolean;
}

function useBotDetail({ serverId, workspaceId, interactive }: WorkspaceBotProps) {
  const { t } = useTranslation();
  const detail = useWorkspaceBot(serverId, workspaceId, interactive);
  const bot = detail.data;
  // A failed refresh keeps the last Bot on screen, so report it in either view.
  const refreshError = detail.error ? (
    <View style={styles.card}>
      <Text style={styles.error} accessibilityRole="alert">
        {detail.error.message}
      </Text>
      <Button
        variant="outline"
        onPress={() => {
          void detail.refetch();
        }}
      >
        {t("bots.reload")}
      </Button>
    </View>
  ) : null;
  return { bot, feedback: detail.isPending ? <BotLoadingSpinner /> : refreshError };
}

export function WorkspaceBotTab({
  onSettings,
  ...props
}: WorkspaceBotProps & { onSettings: () => void }) {
  const { t } = useTranslation();
  const { bot, feedback } = useBotDetail(props);
  if (bot?.state.kind !== "active") return feedback;
  return (
    <View style={styles.root} testID="workspace-bot-tab">
      <PaneContentToolbar>
        <View style={styles.viewSwitch}>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={Settings}
            onPress={onSettings}
            testID="bot-show-settings"
          >
            {t("bots.settings")}
          </Button>
        </View>
      </PaneContentToolbar>
      {feedback}
      <BotChat key={bot.builtinChannelId} {...props} bot={bot} onOpenSettings={onSettings} />
    </View>
  );
}

export function WorkspaceBotSettings({
  onConfigured,
  onRemoved,
  onLayout,
  ...props
}: WorkspaceBotProps & {
  onConfigured: () => void;
  onRemoved: () => void;
  onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const { t } = useTranslation();
  const { bot, feedback } = useBotDetail(props);
  if (bot === undefined) return feedback;
  return (
    <View onLayout={onLayout} style={styles.settings} testID="workspace-bot-settings">
      {feedback}
      {bot && bot.state.kind !== "retired" ? (
        <BotSettings key={bot.builtinChannelId} {...props} bot={bot} onRemoved={onRemoved} />
      ) : canManageBackgroundTasks(props.serverId) ? (
        <BotSetup {...props} onConfigured={onConfigured} />
      ) : (
        <BotSettingsSection enabled={false} disabled>
          <Text style={styles.hint}>{t("bots.notConfigured")}</Text>
        </BotSettingsSection>
      )}
    </View>
  );
}
