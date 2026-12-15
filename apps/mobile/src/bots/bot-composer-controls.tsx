import React from "react";
import { useTranslation } from "react-i18next";
import type { BotView } from "@ait/protocol/bot/types";
import { getProviderIcon } from "@/components/provider-icons";
import { AgentControlTrigger } from "@/composer/agent-controls/control";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { resolveBotExecutionSelection } from "./execution-choice";

/**
 * The Bot's model, drawn as the session composer draws its model picker. The chat never changes
 * the Bot's configuration: pressing it opens the Bot settings, where the model is chosen.
 */
export function BotExecutionPill({
  serverId,
  cwd,
  bot,
  enabled,
  onOpenSettings,
}: {
  serverId: string;
  cwd: string;
  bot: BotView;
  enabled: boolean;
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation();
  const snapshot = useProvidersSnapshot(serverId, { cwd, enabled });
  const { provider } = bot.execution;
  const entry = snapshot.entries?.find((item) => item.provider === provider);
  const { model, modelId } = resolveBotExecutionSelection(bot.execution, entry);
  const modelLabel = model?.label ?? (modelId || t("bots.defaultOption"));
  return (
    <AgentControlTrigger
      icon={getProviderIcon(provider, serverId)}
      surface="toolbar"
      label={t("bots.model")}
      value={modelLabel}
      onPress={onOpenSettings ?? noop}
      disabled={!onOpenSettings}
      accessibilityLabel={`${entry?.label ?? provider} · ${modelLabel}`}
      testID="bot-execution"
    />
  );
}

function noop() {}
