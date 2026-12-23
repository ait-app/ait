import { useCallback, useEffect, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { BotView } from "@ait/protocol/bot/types";
import equal from "fast-deep-equal";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { fetchQueryOptions } from "@/data/query";
import { getSharedHostScope } from "@/hosts/host-groups";
import { selectHostFeature } from "@/runtime/host-features";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatuses,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  buildBotDirectoryRows,
  type BotDirectoryRow,
  type BotDirectoryWorkspace,
} from "./bot-directory";
import { botKeys, fetchWorkspaceBot } from "./queries";

type Hosts = ReturnType<typeof useHosts>;

export interface BotDirectory {
  /** `loading` until something is listed or every reachable host has answered. */
  status: "loading" | "loaded";
  rows: BotDirectoryRow[];
  /** Workspaces whose Bot could not be read. */
  failed: number;
  /** Hosts that are offline, so their Bots are missing or shown as last seen. */
  unreachable: number;
  /** The hosts that can have Bots listed here, for the host filter. */
  hosts: Hosts;
}

interface DirectoryHost {
  /** Whether the host has reported what it supports. */
  reported: boolean;
  supportsBots: boolean;
  /** Whether its workspace list has arrived. */
  hydrated: boolean;
  workspaces: BotDirectoryWorkspace[];
}

const NO_HOSTS: Hosts = [];
const DISABLED: BotDirectory = {
  status: "loading",
  rows: [],
  failed: 0,
  unreachable: 0,
  hosts: NO_HOSTS,
};

/**
 * Every workspace with a Bot, across the hosts that support Bots. A Bot is addressed by
 * its workspace and hosts have no call that lists Bots, so this asks once per workspace:
 * mount it only while its page is on screen (`enabled`).
 */
export function useBotDirectory(enabled: boolean): BotDirectory {
  // Only available hosts contribute to the directory: a saved relay host while signed out
  // or no longer reported by the account must not show up as an unreachable Host.
  const allHosts = useHosts({ availableOnly: true });
  // A project or workspace share is refused `bot.get`; only the owner and node guests may read.
  const readable = useMemo(
    () =>
      enabled
        ? allHosts.filter((host) => (getSharedHostScope(host) ?? "node") === "node")
        : NO_HOSTS,
    [allHosts, enabled],
  );
  const runtime = getHostRuntimeStore();
  const serverIds = useMemo(() => readable.map((host) => host.serverId), [readable]);

  useEffect(() => {
    const releases = serverIds.map((serverId) => runtime.acquireDirectoryDemand(serverId));
    return () => releases.forEach((release) => release());
  }, [runtime, serverIds]);

  // The status map is rebuilt on every host tick; the joined key changes only with a status.
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const statusKey = serverIds.map((id) => statuses.get(id) ?? "connecting").join("|");
  const statusList = useMemo(() => statusKey.split("|"), [statusKey]);

  const directoryHosts = useStoreWithEqualityFn(
    useSessionStore,
    useMemo(
      () => (state: ReturnType<typeof useSessionStore.getState>) =>
        readable.map((host): DirectoryHost => {
          const session = state.sessions[host.serverId];
          const supportsBots = selectHostFeature(state, host.serverId, "workspaceBots");
          return {
            reported: Boolean(session?.serverInfo),
            supportsBots,
            hydrated: session?.hasHydratedWorkspaces === true,
            workspaces: supportsBots
              ? [...(session?.workspaces.values() ?? [])]
                  .filter((workspace) => !workspace.archivingAt)
                  .map((workspace) => ({
                    serverId: host.serverId,
                    serverName: host.label,
                    workspaceId: workspace.id,
                    name: workspace.title?.trim() || workspace.name,
                    projectName:
                      workspace.projectCustomName?.trim() || workspace.projectDisplayName,
                  }))
              : [],
          };
        }),
      [readable],
    ),
    equal,
  );

  const hosts = useMemo(
    () => readable.filter((_, index) => directoryHosts[index]?.supportsBots),
    [directoryHosts, readable],
  );

  const { entries, settling, unreachable } = useMemo(() => {
    // `ask` is false for a host that is not online: its Bots stay listed as last seen.
    const entries: { workspace: BotDirectoryWorkspace; ask: boolean }[] = [];
    let settling = false;
    let unreachable = 0;
    directoryHosts.forEach((host, index) => {
      const status = statusList[index];
      const online = status === "online";
      if (status === "connecting" || status === "idle") settling = true;
      else if (!online && (host.supportsBots || !host.reported)) unreachable += 1;
      if (online && (!host.reported || (host.supportsBots && !host.hydrated))) settling = true;
      for (const workspace of host.workspaces) entries.push({ workspace, ask: online });
    });
    return { entries, settling, unreachable };
  }, [directoryHosts, statusList]);

  const combine = useCallback(
    (results: UseQueryResult<BotView | null>[]): BotDirectory => {
      if (!enabled) return DISABLED;
      const answers = new Map(entries.map(({ workspace }, index) => [workspace, results[index]]));
      const rows = buildBotDirectoryRows(
        entries.map(({ workspace }) => workspace),
        (workspace) => answers.get(workspace)?.data,
      );
      const asked = results.filter((_, index) => entries[index]?.ask);
      const pending = asked.some((result) => result.isPending);
      return {
        status: rows.length === 0 && (pending || settling) ? "loading" : "loaded",
        rows,
        failed: asked.filter((result) => result.isError && result.data === undefined).length,
        unreachable,
        hosts,
      };
    },
    [enabled, entries, hosts, settling, unreachable],
  );

  return useQueries({
    queries: entries.map(({ workspace, ask }) =>
      fetchQueryOptions({
        queryKey: botKeys.bot(workspace.serverId, workspace.workspaceId),
        dataShape: "value",
        staleTimeMs: 10_000,
        refetchInterval: 30_000,
        enabled: ask,
        // One request per workspace: a refusal would only be refused again.
        retry: false,
        queryFn: async (): Promise<BotView | null> => {
          const client = runtime.getClient(workspace.serverId);
          if (!client) throw new Error("Bot unavailable");
          return fetchWorkspaceBot(client, workspace.workspaceId);
        },
      }),
    ),
    combine,
  });
}
