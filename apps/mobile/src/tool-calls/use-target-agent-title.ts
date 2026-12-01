import type { ToolCallDetail } from "@ait/protocol/agent-types";
import { getPaseoToolTargetAgentId } from "@ait/protocol/paseo-tool-presentation/index";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useSessionStore } from "@/stores/session-store";

type SessionStoreSnapshot = ReturnType<typeof useSessionStore.getState>;

interface TargetAgentInput {
  /** The host whose agent made the call. */
  serverId: string | undefined;
  toolName: string;
  detail: ToolCallDetail | undefined;
}

/** The host a call ran on: the one its input names with `hostId`, else the caller's own. */
function targetServerId({ serverId, detail }: TargetAgentInput): string | undefined {
  const input = detail?.type === "unknown" ? detail.input : undefined;
  const hostId =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>).hostId
      : undefined;
  return typeof hostId === "string" && hostId.trim() ? hostId.trim() : serverId;
}

/**
 * Title of the agent a Paseo tool call acts on, looked up on the host the call ran on. An agent
 * id belongs to its host, so a call routed to a host without a session here has no title.
 */
export function selectTargetAgentTitle(
  state: SessionStoreSnapshot,
  input: TargetAgentInput,
): string | undefined {
  const agentId = getPaseoToolTargetAgentId(input.toolName, input.detail);
  const serverId = targetServerId(input);
  if (!serverId || !agentId) return undefined;
  const session = state.sessions[serverId];
  const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  return agent?.title ?? undefined;
}

/** Title of the agent a Paseo tool call acts on, when this host knows it. */
export function useTargetAgentTitle(input: TargetAgentInput): string | undefined {
  const agentId = useMemo(
    () => getPaseoToolTargetAgentId(input.toolName, input.detail),
    [input.toolName, input.detail],
  );
  const serverId = targetServerId(input);
  const readTitle = useCallback(() => {
    if (!serverId || !agentId) return undefined;
    const session = useSessionStore.getState().sessions[serverId];
    return (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))?.title ?? undefined;
  }, [serverId, agentId]);
  // Most tool rows do not target an agent. They must not each subscribe to every session
  // mutation, and target identity only needs parsing when the tool input changes.
  return useSyncExternalStore(
    serverId && agentId ? useSessionStore.subscribe : subscribeToNothing,
    readTitle,
    readTitle,
  );
}

const subscribeToNothing = () => () => {};
