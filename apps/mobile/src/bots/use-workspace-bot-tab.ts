import { useCallback, useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { BotView } from "@ait/protocol/bot/types";
import { useSettings } from "@/hooks/use-settings";
import { getSharedHostScope } from "@/hosts/host-groups";
import { useHostFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { botKeys, useWorkspaceBot } from "./queries";

/** Observe the whole layout, including restored and background tabs with no mounted panel. */
export function useWorkspaceBotTab({
  serverId,
  workspaceId,
  workspaceKey,
  tabs,
  enabled,
}: {
  serverId: string;
  workspaceId: string;
  workspaceKey: string | null;
  tabs: readonly WorkspaceTab[];
  enabled: boolean;
}) {
  const experimental = useSettings((settings) => settings.experimentalFeatures);
  const supported = useHostFeature(serverId, "workspaceBots");
  const host = useHosts().find((candidate) => candidate.serverId === serverId);
  const readable = Boolean(
    enabled && experimental && supported && host && (getSharedHostScope(host) ?? "node") === "node",
  );
  const botTab = tabs.find((tab) => tab.target.kind === "bot");
  const { data: bot } = useWorkspaceBot(serverId, workspaceId, readable, botTab ? 10_000 : 30_000);
  const closeTab = useWorkspaceLayoutStore((state) => state.closeTab);
  const queryClient = useQueryClient();

  // A menu may outlive its render, and setup can open a tab before observers rerender.
  const currentBot = useCallback(
    () => queryClient.getQueryData<BotView | null>(botKeys.bot(serverId, workspaceId)),
    [queryClient, serverId, workspaceId],
  );
  useLayoutEffect(() => {
    if (!workspaceKey || !botTab || bot === undefined || bot?.state.kind === "active") return;
    if (currentBot() === bot) closeTab(workspaceKey, botTab.tabId);
  }, [workspaceKey, botTab, bot, currentBot, closeTab]);

  const canLaunchBot = useCallback(
    () => readable && currentBot()?.state.kind === "active",
    [readable, currentBot],
  );
  return { showBot: readable && bot?.state.kind === "active", canLaunchBot };
}
