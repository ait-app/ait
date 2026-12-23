import { useCallback, useEffect, useMemo, useRef } from "react";
import * as Clipboard from "expo-clipboard";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import {
  resolveWorkspaceScriptLink,
  type WorkspaceScriptLinkTarget,
} from "@/utils/workspace-script-links";

type WorkspaceScript = WorkspaceDescriptor["scripts"][number];

export interface WorkspaceScriptLinks {
  /** The URL resolved for the current host connection, or null when the script serves none. */
  selected: WorkspaceScriptLinkTarget | null;
}

export interface WorkspaceScriptActions {
  start: (scriptName: string) => void;
  stop: (scriptName: string) => void;
  /** Stops the script, then starts it again once the daemon reports it stopped. */
  restart: (scriptName: string) => void;
  copyUrl: (target: WorkspaceScriptLinkTarget) => void;
  resolveLinks: (script: WorkspaceScript) => WorkspaceScriptLinks;
  isStartPending: boolean;
  isStopPending: boolean;
}

export interface UseWorkspaceScriptActionsInput {
  serverId: string;
  workspaceId: string;
  scripts: WorkspaceDescriptor["scripts"];
  onScriptTerminalStarted?: (terminalId: string) => void;
}

/**
 * Run, stop, restart and URL handling for the compact workspace Scripts menu.
 *
 * A restart outlives the press that asked for it — the second half waits for the daemon to
 * report the script stopped — so mount this with whatever owns the menu, not inside a menu page
 * that unmounts when the menu closes.
 */
export function useWorkspaceScriptActions({
  serverId,
  workspaceId,
  scripts,
  onScriptTerminalStarted,
}: UseWorkspaceScriptActionsInput): WorkspaceScriptActions {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const activeConnection = useHostRuntimeSnapshot(serverId)?.activeConnection ?? null;
  const pendingRestartRef = useRef<Set<string>>(new Set());

  const startScriptMutation = useMutation({
    mutationFn: async (scriptName: string) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const result = await client.startWorkspaceScript(workspaceId, scriptName);
      if (result.error) {
        throw new Error(result.error);
      }
      return result;
    },
    onError: (error, scriptName) => {
      toast.show(
        error instanceof Error
          ? error.message
          : t("workspace.scripts.states.startFailed", { scriptName }),
        {
          variant: "error",
        },
      );
    },
    onSuccess: (result) => {
      // ADR-229 hosts return a logical process id, not an attachable PTY.
      if (result.script?.terminalId && !result.script.runId) {
        onScriptTerminalStarted?.(result.script?.terminalId);
      }
    },
  });
  const startScript = startScriptMutation.mutate;

  const stopScriptMutation = useMutation({
    mutationFn: async (scriptName: string) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const script = scripts.find((s) => s.scriptName === scriptName);
      if (script?.runId) {
        const result = await client.stopWorkspaceScript(workspaceId, scriptName);
        if (result.error) throw new Error(result.error);
        return;
      }
      const terminalId = script?.terminalId;
      if (!terminalId) {
        throw new Error(t("workspace.scripts.states.stopFailed", { scriptName }));
      }
      const result = await client.killTerminal(terminalId);
      if (!result.success) {
        throw new Error(t("workspace.scripts.states.stopFailed", { scriptName }));
      }
    },
    onError: (error, scriptName) => {
      pendingRestartRef.current.delete(scriptName);
      toast.show(
        error instanceof Error
          ? error.message
          : t("workspace.scripts.states.stopFailed", { scriptName }),
        {
          variant: "error",
        },
      );
    },
  });
  const stopScript = stopScriptMutation.mutate;

  // Start again once the daemon reports that the previous run stopped.
  useEffect(() => {
    const pending = pendingRestartRef.current;
    if (pending.size === 0) return;
    for (const script of scripts) {
      if (!pending.has(script.scriptName) || script.lifecycle === "running") continue;
      pending.delete(script.scriptName);
      startScript(script.scriptName);
    }
  }, [scripts, startScript]);

  const restart = useCallback(
    (scriptName: string) => {
      pendingRestartRef.current.add(scriptName);
      stopScript(scriptName);
    },
    [stopScript],
  );

  const copyUrl = useCallback(
    (target: WorkspaceScriptLinkTarget) => {
      void Clipboard.setStringAsync(target.url);
      toast.copied(target.label);
    },
    [toast],
  );

  const resolveLinks = useCallback(
    (script: WorkspaceScript): WorkspaceScriptLinks => {
      const link = resolveWorkspaceScriptLink({ script, activeConnection });
      const selected: WorkspaceScriptLinkTarget | null = link;
      return { selected };
    },
    [activeConnection],
  );

  return useMemo(
    () => ({
      start: startScript,
      stop: stopScript,
      restart,
      copyUrl,
      resolveLinks,
      isStartPending: startScriptMutation.isPending,
      isStopPending: stopScriptMutation.isPending,
    }),
    [
      startScript,
      stopScript,
      restart,
      copyUrl,
      resolveLinks,
      startScriptMutation.isPending,
      stopScriptMutation.isPending,
    ],
  );
}
