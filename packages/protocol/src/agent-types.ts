import type { CompactionTimelineItemPayload } from "./messages.js";

export type AgentProvider = string;

export interface AgentMetadata {
  [key: string]: unknown;
}

export type AgentProviderNotice =
  | { type: "info"; message: string }
  | { type: "warning"; message: string }
  | { type: "error"; message: string };

/**
 * Stdio-based MCP server (spawns a subprocess).
 */
export interface McpStdioServerConfig {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /**
   * When true, all tools from this server are always included in the prompt
   * and never deferred behind tool search. Honored by the Claude provider.
   */
  alwaysLoad?: boolean;
}

/**
 * HTTP-based MCP server.
 */
export interface McpHttpServerConfig {
  type: "http";
  url: string;
  headers?: Record<string, string>;
  /**
   * When true, all tools from this server are always included in the prompt
   * and never deferred behind tool search. Honored by the Claude provider.
   */
  alwaysLoad?: boolean;
}

/**
 * SSE-based MCP server (Server-Sent Events over HTTP).
 */
export interface McpSseServerConfig {
  type: "sse";
  url: string;
  headers?: Record<string, string>;
  /**
   * When true, all tools from this server are always included in the prompt
   * and never deferred behind tool search. Honored by the Claude provider.
   */
  alwaysLoad?: boolean;
}

/**
 * Canonical MCP server configuration.
 * Discriminated union by `type` field.
 * Each provider normalizes this to their expected format.
 */
export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig | McpSseServerConfig;

export interface AgentMode {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  colorTier?: string;
}

export type ProviderStatus = "ready" | "loading" | "error" | "unavailable";

export interface AgentModelDefinition {
  provider: AgentProvider;
  id: string;
  aliases?: string[];
  isSelectable?: boolean;
  label: string;
  description?: string;
  isDefault?: boolean;
  metadata?: AgentMetadata;
  contextWindowMaxTokens?: number;
  thinkingOptions?: AgentSelectOption[];
  defaultThinkingOptionId?: string;
}

export interface AgentSelectOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  metadata?: AgentMetadata;
}

export function normalizeAgentModelDefinition(model: AgentModelDefinition): AgentModelDefinition {
  const defaultThinkingOptionId =
    model.defaultThinkingOptionId ?? model.thinkingOptions?.find((option) => option.isDefault)?.id;
  if (!defaultThinkingOptionId || defaultThinkingOptionId === model.defaultThinkingOptionId) {
    return model;
  }
  return { ...model, defaultThinkingOptionId };
}

/** A provider addresses models by ID; repeated rows retain the first definition. */
export function normalizeAgentModelCatalog(models: AgentModelDefinition[]): AgentModelDefinition[] {
  const ids = new Set<string>();
  const unique = models.filter((model) => {
    if (ids.has(model.id)) return false;
    ids.add(model.id);
    return true;
  });
  return unique.length === models.length ? models : unique;
}

export interface BotSessionSupport {
  instructions: "system_prompt" | "turn_prefix";
  readOnlyMode: string | null;
  toolPreapproval: boolean;
  aitTools: boolean;
}

export interface ProviderSnapshotEntry {
  /** Provider-native realtime audio, independent of host speech engines. */
  supportsRealtimeVoice?: boolean;
  /** Whether the host adapter supports listing and importing native sessions. */
  supportsSessionImport?: boolean;
  /** Whether the host adapter can page native session history read-only, without a writer. */
  supportsSessionPreview?: boolean;
  /** Whether the host adapter natively predicts follow-up prompts after turns. */
  supportsPromptSuggestions?: boolean;
  /** Whether the host can change this provider's launch command. */
  supportsLaunchCommand?: boolean;
  provider: AgentProvider;
  status: ProviderStatus;
  enabled: boolean;
  source?: "builtin" | "custom";
  error?: string;
  models?: AgentModelDefinition[];
  modes?: AgentMode[];
  fetchedAt?: string;
  label?: string;
  description?: string;
  iconSvg?: string;
  defaultModeId?: string | null;
  botSession?: BotSessionSupport;
}

export interface AgentFeatureToggle {
  type: "toggle";
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  value: boolean;
}

export interface AgentFeatureSelect {
  type: "select";
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: string;
  /** Desktop toolbar presentation; omitted means labeled. Mobile selectors stay labeled. */
  desktopTrigger?: "icon" | "label";
  value: string | null;
  options: AgentSelectOption[];
}

export type AgentFeature = AgentFeatureToggle | AgentFeatureSelect;

export interface AgentCapabilityFlags {
  supportsRealtimeVoice?: boolean;
  [capability: string]: boolean | undefined;
  supportsStreaming: boolean;
  supportsSessionPersistence: boolean;
  supportsSessionListing?: boolean;
  supportsDynamicModes: boolean;
  supportsMcpServers: boolean;
  supportsReasoningStream: boolean;
  supportsToolInvocations: boolean;
  supportsRewindConversation?: boolean;
  supportsRewindFiles?: boolean;
  supportsRewindBoth?: boolean;
  supportsChildGuide?: boolean;
  supportsChildStop?: boolean;
  supportsDescendantControls?: boolean;
  supportsSteer?: boolean;
}

export type AgentMessagePlacement = "started" | "steering" | "queued";

export interface AgentQueuedInputRetry {
  attempt: number;
  maxAttempts: number;
}

export interface AgentQueuedInput {
  messageId: string;
  text: string;
  imageCount: number;
  attachmentCount: number;
  createdAt: string | null;
  author?: unknown;
  startRetry?: AgentQueuedInputRetry;
}

export interface AgentInputQueue {
  nextTurn: AgentQueuedInput[];
  nextStep: AgentQueuedInput[];
}

export type AgentQueueUpdateAction = "edit" | "remove" | "steer";

export type AgentQueueUpdateErrorCode =
  | "queue-item-not-found"
  | "steer-unavailable"
  | "invalid-input";

export interface AgentPersistenceHandle {
  provider: AgentProvider;
  sessionId: string;
  /** Provider specific handle (Codex thread id, Claude resume token, etc). */
  nativeHandle?: string;
  metadata?: AgentMetadata;
}

export interface AgentUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalCostUsd?: number;
  contextWindowMaxTokens?: number;
  contextWindowUsedTokens?: number;
}

export const TOOL_CALL_ICON_NAMES = [
  "wrench",
  "square_terminal",
  "eye",
  "pencil",
  "search",
  "bot",
  "sparkles",
  "brain",
  "mic_vocal",
] as const;

export type ToolCallIconName = (typeof TOOL_CALL_ICON_NAMES)[number];

export type ToolCallDetail =
  | {
      type: "shell";
      command: string;
      cwd?: string;
      output?: string;
      exitCode?: number | null;
    }
  | {
      type: "read";
      filePath: string;
      content?: string;
      offset?: number;
      limit?: number;
    }
  | {
      type: "edit";
      filePath: string;
      oldString?: string;
      newString?: string;
      unifiedDiff?: string;
    }
  | {
      type: "write";
      filePath: string;
      content?: string;
    }
  | {
      type: "search";
      query: string;
      toolName?: "search" | "grep" | "glob" | "web_search";
      content?: string;
      filePaths?: string[];
      webResults?: Array<{
        title: string;
        url: string;
      }>;
      annotations?: string[];
      numFiles?: number;
      numMatches?: number;
      durationMs?: number;
      durationSeconds?: number;
      truncated?: boolean;
      mode?: "content" | "files_with_matches" | "count";
    }
  | {
      type: "fetch";
      url: string;
      prompt?: string;
      result?: string;
      code?: number;
      codeText?: string;
      bytes?: number;
      durationMs?: number;
    }
  | {
      type: "worktree_setup";
      worktreePath: string;
      branchName: string;
      log: string;
      commands: Array<{
        index: number;
        command: string;
        cwd: string;
        log: string;
        status: "running" | "completed" | "failed";
        exitCode: number | null;
        durationMs?: number;
      }>;
      truncated?: boolean;
    }
  | {
      type: "sub_agent";
      subAgentType?: string;
      description?: string;
      childSessionId?: string;
      log: string;
      actions?: Array<{
        index: number;
        toolName: string;
        summary?: string;
      }>;
    }
  | {
      type: "plain_text";
      label?: string;
      text?: string;
      icon?: ToolCallIconName;
    }
  | {
      type: "plan";
      text: string;
    }
  | {
      type: "unknown";
      input: unknown;
      output: unknown;
    };

interface ToolCallBase {
  [key: string]: unknown;
  type: "tool_call";
  callId: string;
  name: string;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
}

type ToolCallRunningTimelineItem = ToolCallBase & {
  status: "running";
  error: null;
};

type ToolCallCompletedTimelineItem = ToolCallBase & {
  status: "completed";
  error: null;
};

type ToolCallFailedTimelineItem = ToolCallBase & {
  status: "failed";
  error: unknown;
};

type ToolCallCanceledTimelineItem = ToolCallBase & {
  status: "canceled";
  error: null;
};

export type ToolCallTimelineItem =
  | ToolCallRunningTimelineItem
  | ToolCallCompletedTimelineItem
  | ToolCallFailedTimelineItem
  | ToolCallCanceledTimelineItem;

export interface CompactionTimelineItem extends CompactionTimelineItemPayload {
  [key: string]: unknown;
}

export interface PluginTimelineItem {
  type: "plugin";
  id: string;
  pluginId: string;
  kind: string;
  version: number;
  data: JsonValue;
}

export interface AgentTaskItem {
  text: string;
  completed: boolean;
  id?: string;
  status?: "pending" | "in_progress" | "completed";
  activeForm?: string;
  /** Native phase identity and title, preserving provider task groups and their order. */
  group?: { id: string; title: string };
}

/** Ordered speech within a single provider handoff, separate from text turns. */
export interface VoiceTranscriptEntry {
  role: "user" | "assistant" | "unknown";
  text: string;
}

/** Provider-owned speech snapshots and session boundaries, independent of editable text turns. */
export type VoiceTimelineItem = {
  type: "voice";
  id: string;
  sessionId: string;
} & (
  | {
      kind: "transcript";
      role: "user" | "assistant";
      text: string;
      status: "streaming" | "completed";
    }
  | { kind: "session"; status: "started" | "ended" | "failed" }
);

/** The Ait component that wrote an input instead of the user typing it. */
export type UserMessageOrigin =
  | {
      kind: "schedule";
      scheduleId: string;
      runId: string;
      name?: string;
    }
  | { kind: "bot_instructions" }
  | { kind: "bot_wake" }
  | { kind: "ticket_pull"; ticketId: string; pull: number }
  | { kind: "ticket_answer"; ticketId: string }
  /** Status changes of agents this agent waits on (ADR-338). */
  | { kind: "agent_notice" }
  /** An origin kind a newer daemon wrote that this client does not know. */
  | { kind: "other"; other: string };

export type MessageAuthor =
  | { kind: "agent"; shortId: string }
  | { kind: "owner" }
  | {
      kind: "guest";
      userId: string;
      shareId: string;
      ownerId?: string;
      displayName?: string;
      groupId?: string;
      groupName?: string;
      deviceId?: string;
      deviceName?: string;
    };
export type AgentTimelineItem =
  | VoiceTimelineItem
  | {
      type: "user_message";
      text: string;
      messageId?: string;
      clientMessageId?: string;
      /** Provider image URLs or host paths, resolved through the connected daemon. */
      imageSources?: string[];
      voiceTranscript?: VoiceTranscriptEntry[];
      /** Verified by the Host and recovered from the input receipt. */
      author?: MessageAuthor;
      /** Set when Ait generated this input; `text` then holds only the message a person reads. */
      origin?: UserMessageOrigin;
    }
  | { type: "assistant_message"; text: string; messageId?: string }
  | { type: "reasoning"; text: string }
  | ToolCallTimelineItem
  | { type: "todo"; items: AgentTaskItem[] }
  | { type: "error"; message: string; quotaFailureId?: string }
  | {
      type: "notification";
      level: "info" | "warning" | "error";
      message: string;
      metadata?: AgentNotificationMetadata;
    }
  | CompactionTimelineItem
  | PluginTimelineItem;

export type AgentPermissionRequestKind = "tool" | "plan" | "question" | "mode" | "other";

export type AgentPermissionUpdate = AgentMetadata;

export interface AgentPermissionAction {
  id: string;
  label: string;
  behavior: "allow" | "deny";
  variant?: "primary" | "secondary" | "danger";
  intent?: "implement" | "implement_resume" | "dismiss";
}

export interface AgentPermissionRequest {
  id: string;
  provider: AgentProvider;
  name: string;
  kind: AgentPermissionRequestKind;
  title?: string;
  description?: string;
  input?: AgentMetadata;
  detail?: ToolCallDetail;
  suggestions?: AgentPermissionUpdate[];
  actions?: AgentPermissionAction[];
  metadata?: AgentMetadata;
  /** Managed writer Ait ID that receives `agent.permission.resolve.request` for an observed child. */
  ownerAgentId?: string;
  /** Observed child Ait ID that originated this permission request. */
  requestingAgentId?: string;
}

export type AgentPermissionResponse =
  | {
      behavior: "allow";
      selectedActionId?: string;
      updatedInput?: AgentMetadata;
      updatedPermissions?: AgentPermissionUpdate[];
    }
  | {
      behavior: "deny";
      selectedActionId?: string;
      message?: string;
      interrupt?: boolean;
    };

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ProviderOptions = Record<string, JsonValue>;

export interface McpToolRef {
  kind: "mcp";
  server: string;
  tool: string;
}

/**
 * Which MCP servers a session inherits from the harness's own configuration. With
 * `inherited: "none"` it loads only its own `mcpServers`, plus inherited servers named in `keep`.
 */
export interface McpScope {
  inherited: "none";
  keep?: string[];
}

export interface ToolPolicy {
  preapproved: McpToolRef[];
  mcp?: McpScope;
}

export interface AgentSessionConfig {
  provider: AgentProvider;
  cwd: string;
  /**
   * Provider-agnostic system/developer instruction string.
   * Mapped by each provider to its native instruction field.
   */
  systemPrompt?: string;
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
  featureValues?: Record<string, unknown>;
  title?: string | null;
  providerOptions?: ProviderOptions;
  toolPolicy?: ToolPolicy;
  mcpServers?: Record<string, McpServerConfig>;
  /**
   * Internal agents are hidden from listings and don't trigger notifications.
   * They are used for ephemeral system tasks like commit/PR generation.
   */
  internal?: boolean;
}

export type AgentOrchestrationRole = "planner" | "executor";
export type AgentOrchestrationExecutionState = "current" | "unknown";

export interface AgentOrchestrationModelFact {
  id: string;
  label?: string;
}

export interface AgentOrchestrationExecutionFact {
  id: string;
  role: AgentOrchestrationRole | null;
  model?: AgentOrchestrationModelFact;
  observedAt: string;
  state: AgentOrchestrationExecutionState;
}

export interface AgentOrchestrationConfiguration {
  planner?: AgentOrchestrationModelFact;
  executor?: AgentOrchestrationModelFact;
  access: "readonly";
}

export interface AgentOrchestrationRuntimeInfo {
  execution: AgentOrchestrationExecutionFact;
  configuration?: AgentOrchestrationConfiguration;
}

export interface AgentNotificationMetadata extends AgentMetadata {
  orchestrationExecutionId?: string;
  role?: AgentOrchestrationRole | null;
  model?: AgentOrchestrationModelFact;
}

export interface AgentRuntimeExtra extends AgentMetadata {
  orchestration?: AgentOrchestrationRuntimeInfo;
}

export interface AgentRuntimeInfo {
  provider: AgentProvider;
  sessionId: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  modeId?: string | null;
  extra?: AgentRuntimeExtra;
}
