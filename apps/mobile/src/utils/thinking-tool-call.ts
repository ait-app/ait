import type { ToolCallDetail } from "@ait/protocol/agent-types";

/**
 * A thinking block: the reasoning rows the stream renders through ToolCall with an unknown detail
 * payload. The protocol display model titles them in English, so the client localizes that title.
 */
export function isThinkingToolCall(toolName: string, detail?: ToolCallDetail): boolean {
  return toolName.trim().toLowerCase() === "thinking" && (!detail || detail.type === "unknown");
}
