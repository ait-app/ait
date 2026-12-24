import {
  PublicationStatusRequestSchema,
  PublicationAuthorizeRequestSchema,
  PublicationStopRequestSchema,
  PublicationStatusResponseSchema,
  PublicationAuthorizeResponseSchema,
  PublicationStopResponseSchema,
} from "./publication.js";
import { HostStatsRequestSchema, HostStatsResponseSchema } from "./host-monitor.js";
import {
  WorkspaceNotepadGetRequestSchema,
  WorkspaceNotepadGetResponseSchema,
  WorkspaceNotepadWriteRequestSchema,
  WorkspaceNotepadWriteResponseSchema,
} from "./workspace-notepad.js";
import {
  WorkspaceStorageGetRequestSchema,
  WorkspaceStorageGetResponseSchema,
  WorkspaceStorageScanRequestSchema,
  WorkspaceStorageScanResponseSchema,
} from "./workspace-storage.js";
import { SuperWorkspaceSchema, SuperWorkspaceSourceSchema } from "./super-workspace.js";
import { BOT_REQUEST_SCHEMAS, BOT_RESPONSE_SCHEMAS } from "./bot/rpc-schemas.js";
import { AgentProfileSchema, AgentSkillSelectionSchema } from "./agent-profile.js";
export {
  AgentProfileSchema,
  AgentSkillSelectionSchema,
  type AgentProfile,
  type AgentSkillSelection,
} from "./agent-profile.js";
import { TerminalProfileSchema } from "./terminal-profile.js";
export { TerminalProfileSchema, type TerminalProfile } from "./terminal-profile.js";
import { z } from "zod";
import { RelayStatusRequestSchema, RelayStatusResponseSchema } from "./relay.js";
import { TerminalActivitySchema } from "./terminal-activity.js";
import { AGENT_LIFECYCLE_STATUSES } from "./agent-lifecycle.js";
import { MAX_EXPLICIT_AGENT_TITLE_CHARS } from "./agent-title-limits.js";
import { AgentProviderSchema } from "./provider-manifest.js";
import { ProviderPaseoToolsPolicySchema } from "./provider-config.js";
import { TOOL_CALL_ICON_NAMES } from "./agent-types.js";
import { WORKSPACE_LABEL_COLORS } from "./workspace-labels.js";
import {
  ScheduleCreateRequestSchema,
  ScheduleListRequestSchema,
  ScheduleInspectRequestSchema,
  ScheduleLogsRequestSchema,
  SchedulePauseRequestSchema,
  ScheduleResumeRequestSchema,
  ScheduleDeleteRequestSchema,
  ScheduleRunOnceRequestSchema,
  ScheduleRunOnceStartRequestSchema,
  ScheduleUpdateRequestSchema,
  ScheduleCreateResponseSchema,
  ScheduleListResponseSchema,
  ScheduleInspectResponseSchema,
  ScheduleLogsResponseSchema,
  SchedulePauseResponseSchema,
  ScheduleResumeResponseSchema,
  ScheduleDeleteResponseSchema,
  ScheduleRunOnceResponseSchema,
  ScheduleRunOnceStartResponseSchema,
  ScheduleUpdateResponseSchema,
} from "./schedule/rpc-schemas.js";
import {
  BROWSER_AUTOMATION_COMMAND_NAMES,
  BrowserAutomationExecuteRequestSchema,
  BrowserAutomationExecuteResponseSchema,
} from "./browser-automation/rpc-schemas.js";
import {
  ProviderUiStateSchema,
  SideAskRequestSchema,
  SideAskResponseMessageSchema,
  SideCancelRequestSchema,
  SideCancelResponseMessageSchema,
  SideHistoryRequestSchema,
  SideHistoryResponseMessageSchema,
  SideTransferRequestSchema,
  SideTransferResponseMessageSchema,
} from "./side-questions.js";
import {
  PaseoConfigRawSchema,
  PaseoLifecycleCommandRawSchema,
  PaseoMetadataGenerationEntrySchema,
  PaseoMetadataGenerationSchema,
  PaseoScriptEntryRawSchema,
  PaseoWorktreeConfigRawSchema,
  PaseoConfigRevisionSchema,
  ProjectConfigRpcErrorSchema,
  type PaseoConfigRaw,
  type PaseoConfigRevision,
  type PaseoMetadataGeneration,
  type PaseoMetadataGenerationEntry,
  type PaseoScriptEntryRaw,
  type ProjectConfigRpcError,
} from "./paseo-config-schema.js";
export {
  PaseoConfigRawSchema,
  PaseoLifecycleCommandRawSchema,
  PaseoMetadataGenerationEntrySchema,
  PaseoMetadataGenerationSchema,
  PaseoScriptEntryRawSchema,
  PaseoWorktreeConfigRawSchema,
  type PaseoConfigRaw,
  type PaseoConfigRevision,
  type PaseoMetadataGeneration,
  type PaseoMetadataGenerationEntry,
  type PaseoScriptEntryRaw,
  type ProjectConfigRpcError,
};
// ---------------------------------------------------------------------------
// Mutable daemon config schemas (shared between server store and client)
// ---------------------------------------------------------------------------

export const DAEMON_PERMISSIONS = [
  "daemon.read",
  "daemon.manage",
  "tunnel.manage",
  "access.manage",
  "workspace.read",
  "workspace.write",
  "workspace.manage",
  "automation.manage",
] as const;
export const DaemonPermissionSchema = z.enum(DAEMON_PERMISSIONS);

const MutableDaemonProviderModelSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    isDefault: z.boolean().optional(),
  })
  .passthrough();

/** Where a provider's model presets live, and which operations its store supports. */
export const ProviderPresetDescriptorSchema = z.object({
  backend: z.enum(["native", "ait"]),
  canCreate: z.boolean(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
  canRename: z.boolean(),
  reason: z.string().optional(),
});

/** One preset as the unified editor shows it. */
export const ProviderPresetSchema = z.object({
  name: z.string().min(1).max(256),
  model: z
    .string()
    .min(1)
    .max(16 * 1024),
  thinkingOptionId: z.string().max(256).optional(),
  featureValues: z.record(z.string(), z.unknown()).optional(),
});

/** List-only ownership from the same store read; missing metadata stays read-only. */
export const ProviderPresetEntrySchema = ProviderPresetSchema.extend({
  source: z.enum(["ait", "global", "project"]).optional(),
  editable: z.boolean().optional(),
});
export type ProviderPresetEntry = z.infer<typeof ProviderPresetEntrySchema>;

export const ModelPresetSelectionSchema = z.object({
  name: z.string().min(1).max(256),
  source: z.enum(["ait", "global", "project"]),
});
export type ModelPresetSelection = z.infer<typeof ModelPresetSelectionSchema>;

export type ProviderPresetDescriptor = z.infer<typeof ProviderPresetDescriptorSchema>;
export type ProviderPreset = z.infer<typeof ProviderPresetSchema>;

/** One Ait-managed preset for a provider without a native preset store. */
const MutableDaemonProviderPresetSchema = z
  .object({
    name: z.string().min(1).max(256),
    model: z
      .string()
      .min(1)
      .max(16 * 1024),
    thinkingOptionId: z.string().min(1).max(256).optional(),
    featureValues: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const MutableDaemonProviderConfigSchema = z
  .object({
    paseoTools: ProviderPaseoToolsPolicySchema.optional(),
    enabled: z.boolean().optional(),
    promptSuggestions: z.boolean().optional(),
    // A blank command restores automatic discovery. The Host parses quoted arguments.
    launchCommand: z
      .string()
      .refine(
        (command) =>
          !command.includes("\0") &&
          !/[\r\n]/.test(command) &&
          new TextEncoder().encode(command).byteLength <= 4096,
      )
      .optional(),
    additionalModels: z.array(MutableDaemonProviderModelSchema).optional(),
    modelPresets: z.array(MutableDaemonProviderPresetSchema).max(64).optional(),
    // Models the picker lists first, in the order picked; the rest fold behind them. Empty or
    // absent lists every model. The same key Paseo stores, so a shared config reads the same.
    shownModels: z
      .array(
        z
          .string()
          .min(1)
          .max(16 * 1024),
      )
      .max(1024)
      .optional(),
  })
  .passthrough();

const MutableStructuredGenerationProviderSchema = z
  .object({
    provider: z.string().min(1),
    model: z.string().min(1).optional(),
    thinkingOptionId: z.string().min(1).optional(),
  })
  .passthrough();

const MutableMetadataGenerationConfigSchema = z
  .object({
    providers: z.array(MutableStructuredGenerationProviderSchema).default([]),
  })
  .passthrough();

const MutableBrowserToolsConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
  })
  .passthrough();
const MutableRelayConfigSchema = z
  .object({
    enabled: z.boolean(),
  })
  .passthrough();

export const GitWorktreeSubcommandSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);

const PrFollowSchema = z.enum(["off", "notify", "autofix"]);
const GithubSettingsSchema = z.object({
  prFollow: PrFollowSchema.optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
  templates: z.record(z.string(), z.string()).optional(),
});
const LinkedWorkSchema = z.object({
  kind: z.enum(["issue", "pr"]),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  fixes: z.boolean(),
});

export const MutableDaemonConfigSchema = z
  .object({
    // COMPAT(relayConfig): added in v0.2.6, remove after 2027-01-31 when old daemons are unsupported.
    relay: MutableRelayConfigSchema.optional(),
    mcp: z
      .object({
        enabled: z.boolean().optional(),
        injectIntoAgents: z.boolean(),
        acceptPeers: z.boolean().optional(),
      })
      .passthrough(),
    hostnames: z.union([z.literal(true), z.array(z.string())]).optional(),
    cors: z
      .object({
        allowedOrigins: z.array(z.string()),
      })
      .passthrough()
      .optional(),
    trustedProxies: z.union([z.literal(true), z.array(z.string())]).optional(),
    git: z
      .object({
        maxProcessesPerSecond: z.number().int().positive(),
        maxProcessConcurrency: z.number().int().positive(),
      })
      .optional(),
    app: z.object({ baseUrl: z.string() }).optional(),
    catalogRefreshTimeoutMs: z.number().int().positive().optional(),
    browserTools: MutableBrowserToolsConfigSchema.default({
      enabled: false,
    }),
    providers: z.record(z.string(), MutableDaemonProviderConfigSchema).default({}),
    metadataGeneration: MutableMetadataGenerationConfigSchema.default({
      providers: [],
    }),
    github: GithubSettingsSchema.optional(),
    autoArchiveAfterMerge: z.boolean().default(false),
    // Older Hosts omit this field and always run git worktree.
    gitWorktreeSubcommand: GitWorktreeSubcommandSchema.optional(),
    enableTerminalAgentHooks: z.boolean().default(false),
    // Absent on a daemon that does not have the setting, where such turns always notify.
    backgroundAgentNotifications: z.boolean().optional(),
    // Absent on a daemon that does not have the setting, which never reports a suggestion.
    promptSuggestions: z.boolean().optional(),
    appendSystemPrompt: z.string().default(""),
    terminalProfiles: z.array(TerminalProfileSchema).optional(),
    agentProfiles: z.array(AgentProfileSchema).optional(),
    skills: z.object({ selection: AgentSkillSelectionSchema.optional() }).strict().optional(),
  })
  .passthrough();

export const MutableDaemonConfigPatchSchema = z
  .object({
    relay: MutableRelayConfigSchema.partial().optional(),
    mcp: z
      .object({
        injectIntoAgents: z.boolean().optional(),
        acceptPeers: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    browserTools: MutableBrowserToolsConfigSchema.partial().optional(),
    providers: z
      .record(z.string(), MutableDaemonProviderConfigSchema.partial().passthrough())
      .optional(),
    removeProviders: z.array(z.string().min(1)).optional(),
    metadataGeneration: MutableMetadataGenerationConfigSchema.partial().optional(),
    github: GithubSettingsSchema.optional(),
    autoArchiveAfterMerge: z.boolean().optional(),
    gitWorktreeSubcommand: GitWorktreeSubcommandSchema.optional(),
    enableTerminalAgentHooks: z.boolean().optional(),
    backgroundAgentNotifications: z.boolean().optional(),
    promptSuggestions: z.boolean().optional(),
    appendSystemPrompt: z.string().optional(),
    terminalProfiles: z.array(TerminalProfileSchema).optional(),
    agentProfiles: z.array(AgentProfileSchema).optional(),
  })
  .partial()
  .passthrough();

export type MutableDaemonConfig = z.infer<typeof MutableDaemonConfigSchema>;
export type MutableDaemonConfigPatch = z.infer<typeof MutableDaemonConfigPatchSchema>;
import type {
  AgentCapabilityFlags,
  AgentModelDefinition,
  AgentMode,
  AgentNotificationMetadata,
  AgentOrchestrationRuntimeInfo,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  ProviderStatus,
  AgentRuntimeExtra,
  AgentRuntimeInfo,
  AgentTimelineItem,
  AgentProviderNotice,
  ToolCallDetail,
  ToolCallTimelineItem,
  AgentUsage,
  JsonValue,
} from "./agent-types.js";

// WebSocket payloads have already crossed JSON serialization. Keeping this as
// unknown avoids zod-aot's recursive z.json() object-codegen regression.
const JsonWireValueSchema = z.unknown() as z.ZodType<JsonValue>;

export const AgentStatusSchema = z.enum(AGENT_LIFECYCLE_STATUSES);

export const AgentTimelineExportOptionsSchema = z.object({
  format: z.enum(["markdown", "html"]),
  scope: z.enum(["conversation", "timeline"]),
});
export type AgentTimelineExportOptions = z.infer<typeof AgentTimelineExportOptionsSchema>;

/** A single-use download artifact, never a server filesystem path. */
export const AgentTimelineExportResultSchema = AgentTimelineExportOptionsSchema.extend({
  agentId: z.string(),
  source: z.literal("persisted_timeline"),
  token: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z
    .number()
    .int()
    .nonnegative()
    .max(16 * 1024 * 1024),
  entries: z.number().int().nonnegative(),
  expiresAt: z.string(),
});
export type AgentTimelineExportResult = z.infer<typeof AgentTimelineExportResultSchema>;

export const AgentTimelineExportCancelResultSchema = z.object({
  released: z.boolean(),
});
export type AgentTimelineExportCancelResult = z.infer<typeof AgentTimelineExportCancelResultSchema>;
const AgentModeSchema: z.ZodType<AgentMode> = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
  colorTier: z.string().optional(),
});

const ProviderStatusSchema: z.ZodType<ProviderStatus> = z.enum([
  "ready",
  "loading",
  "error",
  "unavailable",
]);

const AgentSelectOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const AgentProviderNoticeSchema: z.ZodType<AgentProviderNotice> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("info"), message: z.string() }),
  z.object({ type: z.literal("warning"), message: z.string() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export const AgentFeatureToggleSchema = z.object({
  type: z.literal("toggle"),
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  tooltip: z.string().optional(),
  icon: z.string().optional(),
  value: z.boolean(),
});

export const AgentFeatureSelectSchema = z.object({
  type: z.literal("select"),
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  tooltip: z.string().optional(),
  icon: z.string().optional(),
  desktopTrigger: z.enum(["icon", "label"]).optional(),
  value: z.string().nullable(),
  options: z.array(AgentSelectOptionSchema),
});

export const AgentFeatureSchema = z.discriminatedUnion("type", [
  AgentFeatureToggleSchema,
  AgentFeatureSelectSchema,
]);

const AgentModelDefinitionSchema = z.object({
  provider: AgentProviderSchema,
  id: z.string(),
  aliases: z.array(z.string()).optional(),
  isSelectable: z.boolean().optional(),
  label: z.string(),
  description: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined)
    .optional(),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  contextWindowMaxTokens: z.number().optional(),
  thinkingOptions: z.array(AgentSelectOptionSchema).optional(),
  defaultThinkingOptionId: z.string().optional(),
}) satisfies z.ZodType<AgentModelDefinition>;

export const BotSessionSupportSchema = z.object({
  instructions: z.enum(["system_prompt", "turn_prefix"]),
  readOnlyMode: z.string().nullable(),
  toolPreapproval: z.boolean(),
  aitTools: z.boolean(),
});

export const ProviderSnapshotEntrySchema = z.object({
  supportsRealtimeVoice: z.boolean().optional(),
  supportsSessionImport: z.boolean().optional(),
  // COMPAT(sessionPreview): added in v0.2.7; absent on hosts without read-only native preview.
  supportsSessionPreview: z.boolean().optional(),
  // Absent on hosts that predate per-provider prompt suggestion capability reporting.
  supportsPromptSuggestions: z.boolean().optional(),
  // Older hosts and providers pinned to a binary omit or disable this setting.
  supportsLaunchCommand: z.boolean().optional(),
  provider: AgentProviderSchema,
  status: ProviderStatusSchema,
  enabled: z.boolean().optional().default(true),
  source: z.enum(["builtin", "custom"]).optional(),
  error: z.string().optional(),
  models: z.array(AgentModelDefinitionSchema).optional(),
  modes: z.array(AgentModeSchema).optional(),
  fetchedAt: z.string().optional(),
  label: z.string().optional(),
  description: z.string().optional(),
  iconSvg: z.string().optional(),
  defaultModeId: z.string().nullable().optional(),
  // Absent on hosts that predate Bot sessions.
  botSession: BotSessionSupportSchema.optional(),
});

export const CompactProviderSnapshotModelSchema = AgentModelDefinitionSchema.omit({
  provider: true,
  thinkingOptions: true,
}).extend({
  thinkingSet: z.number().int().nonnegative().optional(),
});

export const ProviderSnapshotThinkingSetSchema = z.object({
  options: z.array(AgentSelectOptionSchema),
  defaultOptionId: z.string().optional(),
});

export const CompactProviderSnapshotEntrySchema = ProviderSnapshotEntrySchema.omit({
  models: true,
}).extend({
  models: z.array(CompactProviderSnapshotModelSchema).optional(),
});

export const CompactProviderSnapshotSchema = z.object({
  entries: z.array(CompactProviderSnapshotEntrySchema),
  thinkingSets: z.array(ProviderSnapshotThinkingSetSchema),
});

const AgentCapabilityFlagsSchema: z.ZodType<AgentCapabilityFlags> = z
  .object({
    supportsStreaming: z.boolean(),
    supportsSessionPersistence: z.boolean(),
    supportsSessionListing: z.boolean().optional(),
    supportsRealtimeVoice: z.boolean().optional(),
    supportsDynamicModes: z.boolean(),
    supportsMcpServers: z.boolean(),
    supportsReasoningStream: z.boolean(),
    supportsToolInvocations: z.boolean(),
    // COMPAT(rewind): added in v0.1.X, drop when floor >= v0.1.X.
    supportsRewindConversation: z.boolean().optional().default(false),
    // COMPAT(rewind): added in v0.1.X, drop when floor >= v0.1.X.
    supportsRewindFiles: z.boolean().optional().default(false),
    // COMPAT(rewind): added in v0.1.X, drop when floor >= v0.1.X.
    supportsRewindBoth: z.boolean().optional().default(false),
    supportsChildGuide: z.boolean().optional(),
    supportsChildStop: z.boolean().optional(),
    supportsDescendantControls: z.boolean().optional(),
    supportsSteer: z.boolean().optional(),
  })
  .catchall(z.boolean());

export const AgentMessagePlacementSchema = z.enum(["started", "steering", "queued"]);

export const AgentQueuedInputRetrySchema = z.object({
  attempt: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
});

export const AgentQueuedInputSchema = z.object({
  messageId: z.string(),
  text: z.string(),
  imageCount: z.number().int().nonnegative(),
  attachmentCount: z.number().int().nonnegative(),
  createdAt: z.string().nullable(),
  author: z.unknown().optional(),
  startRetry: AgentQueuedInputRetrySchema.optional(),
});

export const AgentInputQueueSchema = z.object({
  nextTurn: z.array(AgentQueuedInputSchema),
  nextStep: z.array(AgentQueuedInputSchema),
});

export const AgentQueueUpdateActionSchema = z.enum(["edit", "remove", "steer"]);

export const AgentQueueUpdateErrorCodeSchema = z.enum([
  "queue-item-not-found",
  "steer-unavailable",
  "invalid-input",
]);

const AgentUsageSchema: z.ZodType<AgentUsage> = z.object({
  inputTokens: z.number().optional(),
  cachedInputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  totalCostUsd: z.number().optional(),
  contextWindowMaxTokens: z.number().optional(),
  contextWindowUsedTokens: z.number().optional(),
});

const McpStdioServerConfigSchema = z.object({
  type: z.literal("stdio"),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  alwaysLoad: z.boolean().optional(),
});

const McpHttpServerConfigSchema = z.object({
  type: z.literal("http"),
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  alwaysLoad: z.boolean().optional(),
});

const McpSseServerConfigSchema = z.object({
  type: z.literal("sse"),
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  alwaysLoad: z.boolean().optional(),
});

const McpServerConfigSchema = z.discriminatedUnion("type", [
  McpStdioServerConfigSchema,
  McpHttpServerConfigSchema,
  McpSseServerConfigSchema,
]);

const ProviderOptionsSchema = z.record(z.string(), z.json());

const McpToolRefSchema = z
  .object({
    kind: z.literal("mcp"),
    server: z.string().trim().min(1),
    tool: z.string().trim().min(1),
  })
  .strict();

const McpScopeSchema = z
  .object({
    inherited: z.literal("none"),
    keep: z.array(z.string().trim().min(1)).max(128).optional(),
  })
  .strict();

const ToolPolicySchema = z
  .object({
    preapproved: z.array(McpToolRefSchema),
    mcp: McpScopeSchema.optional(),
  })
  .strict();

const AgentSessionConfigSchema = z.object({
  provider: AgentProviderSchema,
  cwd: z.string(),
  modeId: z.string().optional(),
  model: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  featureValues: z.record(z.string(), z.unknown()).optional(),
  title: z.string().trim().min(1).max(MAX_EXPLICIT_AGENT_TITLE_CHARS).optional().nullable(),
  providerOptions: ProviderOptionsSchema.optional(),
  toolPolicy: ToolPolicySchema.optional(),
  systemPrompt: z.string().optional(),
  mcpServers: z.record(z.string(), McpServerConfigSchema).optional(),
});

const AgentPermissionUpdateSchema = z.record(z.string(), z.unknown());
const AgentPermissionActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
  intent: z.enum(["implement", "implement_resume", "dismiss"]).optional(),
});

export const AgentPermissionResponseSchema: z.ZodType<AgentPermissionResponse> =
  z.discriminatedUnion("behavior", [
    z.object({
      behavior: z.literal("allow"),
      selectedActionId: z.string().optional(),
      updatedInput: z.record(z.string(), z.unknown()).optional(),
      updatedPermissions: z.array(AgentPermissionUpdateSchema).optional(),
    }),
    z.object({
      behavior: z.literal("deny"),
      selectedActionId: z.string().optional(),
      message: z.string().optional(),
      interrupt: z.boolean().optional(),
    }),
  ]);

export const AgentPermissionRequestPayloadSchema: z.ZodType<AgentPermissionRequest, unknown> =
  z.object({
    id: z.string(),
    provider: AgentProviderSchema,
    name: z.string(),
    kind: z.enum(["tool", "plan", "question", "mode", "other"]),
    title: z.string().optional(),
    description: z.string().optional(),
    input: z.record(z.string(), z.unknown()).optional(),
    detail: z.lazy(() => ToolCallDetailPayloadSchema).optional(),
    suggestions: z.array(AgentPermissionUpdateSchema).optional(),
    actions: z.array(AgentPermissionActionSchema).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    ownerAgentId: z.string().min(1).optional(),
    requestingAgentId: z.string().min(1).optional(),
  });

const UnknownValueSchema = z.union([
  z.null(),
  z.boolean(),
  z.number(),
  z.string(),
  z.array(z.unknown()),
  z.object({}).passthrough(),
]);

const NonNullUnknownSchema = z.union([
  z.boolean(),
  z.number(),
  z.string(),
  z.array(z.unknown()),
  z.object({}).passthrough(),
]);

const WorktreeSetupCommandSnapshotSchema = z.object({
  index: z.number().int().positive(),
  command: z.string(),
  cwd: z.string(),
  log: z.string().optional().default(""),
  status: z.enum(["running", "completed", "failed"]),
  exitCode: z.number().nullable(),
  durationMs: z.number().nonnegative().optional(),
});

const WorktreeSetupDetailPayloadSchema = z.object({
  type: z.literal("worktree_setup"),
  worktreePath: z.string(),
  branchName: z.string(),
  log: z.string(),
  commands: z.array(WorktreeSetupCommandSnapshotSchema),
  truncated: z.boolean().optional(),
});

const ToolCallDetailPayloadSchema: z.ZodType<ToolCallDetail, unknown> = z.discriminatedUnion(
  "type",
  [
    WorktreeSetupDetailPayloadSchema,
    z.object({
      type: z.literal("shell"),
      command: z.string(),
      cwd: z.string().optional(),
      output: z.string().optional(),
      exitCode: z.number().nullable().optional(),
    }),
    z.object({
      type: z.literal("read"),
      filePath: z.string(),
      content: z.string().optional(),
      offset: z.number().optional(),
      limit: z.number().optional(),
    }),
    z.object({
      type: z.literal("edit"),
      filePath: z.string(),
      oldString: z.string().optional(),
      newString: z.string().optional(),
      unifiedDiff: z.string().optional(),
    }),
    z.object({
      type: z.literal("write"),
      filePath: z.string(),
      content: z.string().optional(),
    }),
    z.object({
      type: z.literal("search"),
      query: z.string(),
      toolName: z.enum(["search", "grep", "glob", "web_search"]).optional(),
      content: z.string().optional(),
      filePaths: z.array(z.string()).optional(),
      webResults: z
        .array(
          z.object({
            title: z.string(),
            url: z.string(),
          }),
        )
        .optional(),
      annotations: z.array(z.string()).optional(),
      numFiles: z.number().optional(),
      numMatches: z.number().optional(),
      durationMs: z.number().optional(),
      durationSeconds: z.number().optional(),
      truncated: z.boolean().optional(),
      mode: z.enum(["content", "files_with_matches", "count"]).optional(),
    }),
    z.object({
      type: z.literal("fetch"),
      url: z.string(),
      prompt: z.string().optional(),
      result: z.string().optional(),
      code: z.number().optional(),
      codeText: z.string().optional(),
      bytes: z.number().optional(),
      durationMs: z.number().optional(),
    }),
    z.object({
      type: z.literal("sub_agent"),
      subAgentType: z.string().optional(),
      description: z.string().optional(),
      childSessionId: z.string().optional(),
      log: z.string(),
      // Compat cruft for clients <= 0.1.65-beta.3 that required this field. Producers still
      // emit `[]`; nothing reads it. Drop the field (and the `[]` emissions) once those
      // clients are no longer in the field.
      actions: z
        .array(
          z.object({
            index: z.number().int().positive(),
            toolName: z.string(),
            summary: z.string().optional(),
          }),
        )
        .optional(),
    }),
    z.object({
      type: z.literal("plain_text"),
      label: z.string().optional(),
      text: z.string().optional(),
      icon: z.enum(TOOL_CALL_ICON_NAMES).optional(),
    }),
    z.object({
      type: z.literal("plan"),
      text: z.string(),
    }),
    z.object({
      type: z.literal("unknown"),
      input: UnknownValueSchema,
      output: UnknownValueSchema,
    }),
  ],
);

const ToolCallBasePayloadSchema = z.object({
  type: z.literal("tool_call"),
  callId: z.string(),
  name: z.string(),
  detail: ToolCallDetailPayloadSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const ToolCallRunningPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("running"),
  error: z.null(),
});

const ToolCallCompletedPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("completed"),
  error: z.null(),
});

const ToolCallFailedPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("failed"),
  error: NonNullUnknownSchema,
});

const ToolCallCanceledPayloadSchema = ToolCallBasePayloadSchema.extend({
  status: z.literal("canceled"),
  error: z.null(),
});

const ToolCallTimelineItemPayloadSchema: z.ZodType<ToolCallTimelineItem, unknown> =
  z.discriminatedUnion("status", [
    ToolCallRunningPayloadSchema,
    ToolCallCompletedPayloadSchema,
    ToolCallFailedPayloadSchema,
    ToolCallCanceledPayloadSchema,
  ]);

export const CompactionTimelineItemPayloadSchema = z.object({
  type: z.literal("compaction"),
  status: z.enum(["loading", "completed", "failed"]),
  compactionId: z.string().optional(),
  trigger: z.enum(["auto", "manual"]).optional(),
  preTokens: z.number().optional(),
});

export type CompactionTimelineItemPayload = z.infer<typeof CompactionTimelineItemPayloadSchema>;

export const VoiceTranscriptSchema = z
  .array(
    z.object({
      role: z.enum(["user", "assistant", "unknown"]),
      text: z.string(),
    }),
  )
  .max(256);

const KnownUserMessageOriginSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("schedule"),
    scheduleId: z.string(),
    runId: z.string(),
    name: z.string().optional(),
  }),
  z.object({ kind: z.literal("bot_instructions") }),
  z.object({ kind: z.literal("bot_wake") }),
  // Activity on a pull request a Bot ticket follows, and an answer to a worker's question (ADR-287).
  z.object({
    kind: z.literal("ticket_pull"),
    ticketId: z.string(),
    pull: z.number().int(),
  }),
  z.object({ kind: z.literal("ticket_answer"), ticketId: z.string() }),
  // A status change of an agent the agent waits on (ADR-338).
  z.object({ kind: z.literal("agent_notice") }),
]);

/** Origin kinds this client knows; a malformed origin of one of them is still rejected. */
const KNOWN_USER_MESSAGE_ORIGIN_KIND =
  /^(?!(?:schedule|bot_instructions|bot_wake|ticket_pull|ticket_answer|agent_notice|other)$)/;

// An origin kind a newer daemon added: kept as `other`, so one such row degrades to an unlabelled
// item instead of failing the timeline page or stream message that carries it.
export const UserMessageOriginSchema = z.union([
  KnownUserMessageOriginSchema,
  z
    .object({ kind: z.string().regex(KNOWN_USER_MESSAGE_ORIGIN_KIND) })
    .transform(({ kind }) => ({ kind: "other" as const, other: kind })),
]);

export const VoiceTimelineItemSchema = z.intersection(
  z.object({
    type: z.literal("voice"),
    id: z.string(),
    sessionId: z.string(),
  }),
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("transcript"),
      role: z.enum(["user", "assistant"]),
      text: z.string(),
      status: z.enum(["streaming", "completed"]),
    }),
    z.object({
      kind: z.literal("session"),
      status: z.enum(["started", "ended", "failed"]),
    }),
  ]),
);

const AgentTaskItemPayloadSchema = z.object({
  text: z.string(),
  completed: z.boolean(),
  id: z.string().optional(),
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
  activeForm: z.string().optional(),
  group: z.object({ id: z.string(), title: z.string() }).optional(),
});

export const AgentOrchestrationModelFactSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1).optional(),
});

export const AgentOrchestrationExecutionFactSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["planner", "executor"]).nullable(),
  model: AgentOrchestrationModelFactSchema.optional(),
  observedAt: z.string().min(1),
  state: z.enum(["current", "unknown"]),
});

export const AgentOrchestrationConfigurationSchema = z.object({
  planner: AgentOrchestrationModelFactSchema.optional(),
  executor: AgentOrchestrationModelFactSchema.optional(),
  access: z.literal("readonly"),
});

export const AgentOrchestrationRuntimeInfoSchema: z.ZodType<AgentOrchestrationRuntimeInfo> =
  z.object({
    execution: AgentOrchestrationExecutionFactSchema,
    configuration: AgentOrchestrationConfigurationSchema.optional(),
  });

const AgentNotificationMetadataSchema: z.ZodType<AgentNotificationMetadata> = z
  .object({
    orchestrationExecutionId: z.string().min(1).optional(),
    role: z.enum(["planner", "executor"]).nullable().optional(),
    model: AgentOrchestrationModelFactSchema.optional(),
  })
  .catchall(z.unknown());

export const MessageAuthorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner") }),
  z.object({ kind: z.literal("agent"), shortId: z.string().min(1).max(8) }),
  z.object({
    kind: z.literal("guest"),
    userId: z.uuid(),
    shareId: z.uuid(),
    ownerId: z.uuid().optional(),
    displayName: z.string().optional(),
    groupId: z.uuid().optional(),
    groupName: z.string().optional(),
    deviceId: z.uuid().optional(),
    deviceName: z.string().optional(),
  }),
]);

// zod-aot 0.20.4 miscompiles this as a nested discriminated union by omitting
// the inner tool_call branch from the generated outer dispatch.
export const AgentTimelineItemPayloadSchema: z.ZodType<AgentTimelineItem, unknown> = z.union([
  VoiceTimelineItemSchema,
  z.object({
    type: z.literal("user_message"),
    text: z.string(),
    messageId: z.string().optional(),
    clientMessageId: z.string().optional(),
    imageSources: z.array(z.string()).optional(),
    voiceTranscript: VoiceTranscriptSchema.optional(),
    author: MessageAuthorSchema.optional(),
    origin: UserMessageOriginSchema.optional(),
  }),
  z.object({
    type: z.literal("assistant_message"),
    text: z.string(),
    messageId: z.string().optional(),
  }),
  z.object({
    type: z.literal("reasoning"),
    text: z.string(),
  }),
  ToolCallTimelineItemPayloadSchema,
  z.object({
    type: z.literal("todo"),
    items: z.array(AgentTaskItemPayloadSchema),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    quotaFailureId: z.guid().optional(),
  }),
  z.object({
    type: z.literal("notification"),
    level: z.enum(["info", "warning", "error"]),
    message: z.string(),
    metadata: AgentNotificationMetadataSchema.nullable()
      .transform((value) => value ?? undefined)
      .optional(),
  }),
  CompactionTimelineItemPayloadSchema,
  z.object({
    type: z.literal("plugin"),
    id: z.string(),
    pluginId: z.string().regex(/^[a-z][a-z0-9-]*$/),
    kind: z.string(),
    version: z.number(),
    data: JsonWireValueSchema,
  }),
]);

export const AgentStreamEventPayloadSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("commands_changed") }),
  z.object({
    type: z.literal("queue_updated"),
    provider: AgentProviderSchema,
    queue: AgentInputQueueSchema,
  }),
  z.object({
    type: z.literal("thread_started"),
    sessionId: z.string(),
    provider: AgentProviderSchema,
  }),
  z.object({
    type: z.literal("turn_started"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
  }),
  z.object({
    type: z.literal("turn_completed"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
    usage: AgentUsageSchema.optional(),
  }),
  z.object({
    type: z.literal("usage_updated"),
    provider: AgentProviderSchema,
    // Older Rust hosts emitted null before the native turn ID was known.
    turnId: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
    usage: AgentUsageSchema,
  }),
  z.object({
    type: z.literal("turn_failed"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
    error: z.string(),
    code: z.string().optional(),
    diagnostic: z.string().optional(),
  }),
  z.object({
    type: z.literal("turn_canceled"),
    provider: AgentProviderSchema,
    turnId: z.string().optional(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal("timeline"),
    provider: AgentProviderSchema,
    item: AgentTimelineItemPayloadSchema,
    turnId: z.string().optional(),
  }),
  z.object({
    type: z.literal("permission_requested"),
    provider: AgentProviderSchema,
    request: AgentPermissionRequestPayloadSchema,
  }),
  z.object({
    type: z.literal("permission_resolved"),
    provider: AgentProviderSchema,
    requestId: z.string(),
    resolution: AgentPermissionResponseSchema,
  }),
  z.object({
    type: z.literal("attention_required"),
    provider: AgentProviderSchema,
    reason: z.enum(["finished", "error", "permission"]),
    timestamp: z.string(),
    shouldNotify: z.boolean(),
    notification: z
      .object({
        title: z.string(),
        body: z.string(),
        data: z.object({
          serverId: z.string(),
          workspaceId: z.string().optional(),
          agentId: z.string(),
          reason: z.enum(["finished", "error", "permission"]),
        }),
      })
      .optional(),
  }),
]);

const AgentPersistenceHandleSchema: z.ZodType<AgentPersistenceHandle | null> = z
  .object({
    provider: AgentProviderSchema,
    sessionId: z.string(),
    nativeHandle: z
      .string()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
  })
  .nullable();

const AgentRuntimeExtraSchema: z.ZodType<AgentRuntimeExtra> = z
  .object({
    orchestration: AgentOrchestrationRuntimeInfoSchema.optional(),
  })
  .catchall(z.unknown());

const AgentRuntimeInfoSchema: z.ZodType<AgentRuntimeInfo> = z.object({
  provider: AgentProviderSchema,
  sessionId: z.string().nullable(),
  model: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  extra: AgentRuntimeExtraSchema.nullable()
    .transform((value) => value ?? undefined)
    .optional(),
});

const AgentActiveTurnPayloadSchema = z.object({
  turnId: z.string(),
  startedAt: z.string().nullable(),
});

export const AgentObservationPayloadSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  rootAgentId: z.string(),
  nativeId: z.string(),
  status: z.enum(["running", "completed", "failed", "canceled", "unknown"]),
  health: z.enum(["current", "stale", "unavailable"]),
  observedAt: z.string(),
  description: z.string().nullable(),
  subtitle: z.string().nullable(),
});
export type AgentObservationPayload = z.infer<typeof AgentObservationPayloadSchema>;

export const AgentSnapshotPayloadSchema = z.object({
  modelPresetRevision: z.number().int().nonnegative().optional(),
  hasSelectedModelPreset: z.boolean().optional(),
  management: z.enum(["managed", "observed"]).optional(),
  parentAgentId: z.string().nullable().optional(),
  observation: AgentObservationPayloadSchema.optional(),
  id: z.string(),
  provider: AgentProviderSchema,
  cwd: z.string(),
  workspaceId: z.string().optional(),
  model: z.string().nullable(),
  features: z.array(AgentFeatureSchema).optional(),
  thinkingOptionId: z.string().nullable().optional(),
  effectiveThinkingOptionId: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUserMessageAt: z.string().nullable(),
  status: AgentStatusSchema,
  activeTurn: AgentActiveTurnPayloadSchema.nullable().optional(),
  capabilities: AgentCapabilityFlagsSchema,
  currentModeId: z.string().nullable(),
  availableModes: z.array(AgentModeSchema),
  pendingPermissions: z.array(AgentPermissionRequestPayloadSchema),
  persistence: AgentPersistenceHandleSchema.nullable(),
  runtimeInfo: AgentRuntimeInfoSchema.optional(),
  lastUsage: AgentUsageSchema.optional(),
  // Rust serializes an absent error as null; keep the SDK's optional-string output.
  lastError: z
    .string()
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
  title: z.string().nullable(),
  labels: z.record(z.string(), z.string()).default({}),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  providerUnavailable: z.boolean().optional(),
  /**
   * COMPAT(providerUi): added in v0.2.11, remove the optional parse once the
   * supported daemon floor projects it. Additive: older daemons never send it
   * and older clients ignore it; later provider-UI features extend this object.
   */
  providerUi: ProviderUiStateSchema.optional(),
  inputQueue: AgentInputQueueSchema.optional(),
});

export type AgentSnapshotPayload = z.infer<typeof AgentSnapshotPayloadSchema>;

// BTW side-question contract (task09). Consumers import it alongside the other
// snapshot payloads; the schemas live in `side-questions.ts`.
export {
  BtwHistoryRecordSchema,
  BtwHistoryTurnSchema,
  ProviderUiStateSchema,
  SIDE_QUESTION_LIMITS,
  SIDE_QUESTION_REASONS,
  SideAskRequestSchema,
  SideAskResponseMessageSchema,
  SideAskResponseSchema,
  SideCancelRequestSchema,
  SideCancelResponseMessageSchema,
  SideCancelResponseSchema,
  SideContextEntrySchema,
  SideContextSnapshotSchema,
  SideHistoryRequestSchema,
  SideHistoryResponseMessageSchema,
  SideTransferRequestSchema,
  SideTransferResponseMessageSchema,
  SideQuestionsStateSchema,
  SideReceiptStateSchema,
  SideStrategySchema,
  SideTopicSchema,
  SideTurnStatusSchema,
  BtwImageSchema,
  canFollowUp,
  latestSideTurn,
} from "./side-questions.js";
export type {
  BtwHistoryRecord,
  BtwHistoryTurn,
  BtwImage,
  ProviderUiState,
  SideAskRequest,
  SideAskResponse,
  SideAskResponseMessage,
  SideCancelRequest,
  SideCancelResponse,
  SideCancelResponseMessage,
  SideContextEntry,
  SideContextSnapshot,
  SideHistoryRequest,
  SideHistoryResponseMessage,
  SideTransferRequest,
  SideTransferResponseMessage,
  SideQuestionsState,
  SideReceiptState,
  SideStrategy,
  SideTopic,
  SideTurnStatus,
} from "./side-questions.js";

export type AgentStreamEventPayload = z.infer<typeof AgentStreamEventPayloadSchema>;

export const RecentProviderSessionDescriptorPayloadSchema = z.object({
  providerId: z.string(),
  providerLabel: z.string(),
  providerHandleId: z.string(),
  cwd: z.string(),
  title: z.string().nullable(),
  firstPromptPreview: z.string().nullable(),
  lastPromptPreview: z.string().nullable(),
  lastActivityAt: z.string(),
});

// ============================================================================
// Session Inbound Messages (Session receives these)
// ============================================================================

export const VoiceAudioChunkMessageSchema = z.object({
  type: z.literal("voice.audio.chunk"),
  audio: z.string(), // base64 encoded
  format: z.string(),
  isLast: z.boolean(),
});

export const AbortRequestMessageSchema = z.object({
  type: z.literal("voice.abort.request"),
});

export const AudioPlayedMessageSchema = z.object({
  type: z.literal("voice.audio.played"),
  id: z.string(),
});

const AgentDirectoryFilterSchema = z.object({
  workspaceIds: z.array(z.string().min(1).max(256)).max(200).optional(),
  labels: z.record(z.string(), z.string()).optional(),
  projectKeys: z.array(z.string()).optional(),
  statuses: z.array(AgentStatusSchema).optional(),
  includeArchived: z.boolean().optional(),
  requiresAttention: z.boolean().optional(),
  thinkingOptionId: z.string().nullable().optional(),
});

export const DeleteAgentRequestMessageSchema = z.object({
  type: z.literal("agent.delete.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const ArchiveAgentRequestMessageSchema = z.object({
  type: z.literal("agent.archive.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const CloseItemsRequestMessageSchema = z.object({
  type: z.literal("agent.items.close.request"),
  agentIds: z.array(z.string()).default([]),
  terminalIds: z.array(z.string()).default([]),
  requestId: z.string(),
});

export const UpdateAgentRequestMessageSchema = z.object({
  type: z.literal("agent.update.request"),
  agentId: z.string(),
  name: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  requestId: z.string(),
});

// The daemon accepts only image bytes chosen or acquired by the client. It must
// never fetch a user-provided URL on the host's network.
export const ProjectIconSourceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("automatic") }),
  z.object({ type: z.literal("upload"), data: z.string() }),
]);

export const ProjectRenameRequestSchema = z.object({
  type: z.literal("project.rename.request"),
  projectId: z.string(),
  // Null or empty string clears the override and reverts to the derived name.
  customName: z.string().nullable(),
  requestId: z.string(),
});

export const ProjectIconSetRequestSchema = z.object({
  type: z.literal("project.icon.set.request"),
  projectId: z.string(),
  source: ProjectIconSourceSchema,
  requestId: z.string(),
});

export const ProjectRemoveRequestSchema = z.object({
  type: z.literal("project.remove.request"),
  projectId: z.string(),
  requestId: z.string(),
});

export const WorkspaceTitleSetRequestSchema = z.object({
  type: z.literal("workspace.title.set.request"),
  workspaceId: z.string(),
  // Null or empty string clears the title and reverts to the derived name.
  title: z.string().nullable(),
  requestId: z.string(),
});

export const WorkspacePinSetRequestSchema = z.object({
  type: z.literal("workspace.pin.set.request"),
  workspaceId: z.string(),
  pinned: z.boolean(),
  requestId: z.string(),
});

export const WorkspaceLabelColorSchema = z.enum(WORKSPACE_LABEL_COLORS);
export const WorkspaceLabelDefinitionSchema = z.object({
  name: z.string(),
  color: WorkspaceLabelColorSchema,
});
const WorkspaceLabelSyncCursorSchema = z.object({
  generation: z.string(),
  afterSeq: z.number().int().nonnegative(),
});

export const WorkspaceLabelListRequestSchema = z.object({
  type: z.literal("workspace.label.list.request"),
  requestId: z.string(),
  subscribe: z.object({ subscriptionId: z.string().optional() }).optional(),
  sync: WorkspaceLabelSyncCursorSchema.optional(),
});
export const WorkspaceLabelAssignmentSetRequestSchema = z.object({
  type: z.literal("workspace.label.assignment.set.request"),
  requestId: z.string(),
  workspaceId: z.string(),
  label: WorkspaceLabelDefinitionSchema,
  assigned: z.boolean(),
});
/**
 * Editing a label is one operation. A name and a colour are two fields of one thing, and two
 * RPCs can land half-applied — leaving the catalog in a state the user never asked for and the
 * UI with nothing true to say. Both fields are optional; omitting one leaves it alone.
 */
export const WorkspaceLabelUpdateRequestSchema = z.object({
  type: z.literal("workspace.label.update.request"),
  requestId: z.string(),
  name: z.string(),
  newName: z.string().optional(),
  color: WorkspaceLabelColorSchema.optional(),
});
export const WorkspaceLabelDeleteRequestSchema = z.object({
  type: z.literal("workspace.label.delete.request"),
  requestId: z.string(),
  name: z.string(),
});
export const WorkspaceLabelDeleteInspectRequestSchema = z.object({
  type: z.literal("workspace.label.delete.inspect.request"),
  requestId: z.string(),
  name: z.string(),
});

export const WorkspaceRecoveryInspectRequestSchema = z.object({
  type: z.literal("workspace.recovery.inspect.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const WorkspaceRecoveryRestoreRequestSchema = z.object({
  type: z.literal("workspace.recovery.restore.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const SetVoiceModeMessageSchema = z.object({
  type: z.literal("voice.mode.set.request"),
  enabled: z.boolean(),
  agentId: z.string().optional(),
  requestId: z.string().optional(),
});

// COMPAT(githubAttachmentKinds): legacy wire attachment retained when
// forge-neutral attachments shipped in v0.2.0-beta.1. Stop emitting it after
// 2027-01-17 once supported client and daemon floors are >= v0.2.0.
export const GitHubPrAttachmentSchema = z.object({
  type: z.literal("github_pr"),
  mimeType: z.literal("application/github-pr"),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable().optional(),
  baseRefName: z.string().nullable().optional(),
  headRefName: z.string().nullable().optional(),
});

export const ForgeChangeRequestAttachmentSchema = z.object({
  type: z.literal("forge_change_request"),
  mimeType: z.literal("application/paseo-forge-change-request"),
  forge: z.string().optional().default("github"),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable().optional(),
  projectPath: z.string().optional(),
  baseRefName: z.string().nullable().optional(),
  headRefName: z.string().nullable().optional(),
});

// COMPAT(githubAttachmentKinds): legacy wire attachment retained when
// forge-neutral attachments shipped in v0.2.0-beta.1. Stop emitting it after
// 2027-01-17 once supported client and daemon floors are >= v0.2.0.
export const GitHubIssueAttachmentSchema = z.object({
  type: z.literal("github_issue"),
  mimeType: z.literal("application/github-issue"),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable().optional(),
});

export const ForgeIssueAttachmentSchema = z.object({
  type: z.literal("forge_issue"),
  mimeType: z.literal("application/paseo-forge-issue"),
  forge: z.string().optional().default("github"),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  body: z.string().nullable().optional(),
  projectPath: z.string().optional(),
});

export const ExternalResourceAttachmentMetadataSchema = z.object({
  provider: z.string(),
  providerLabel: z.string(),
  resourceType: z.string(),
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
});

export const TextAttachmentSchema = z
  .object({
    type: z.literal("text"),
    mimeType: z.literal("text/plain"),
    contextKind: z.string().optional(),
    title: z.string().nullable().optional(),
    text: z.string(),
    externalResource: ExternalResourceAttachmentMetadataSchema.optional(),
  })
  .transform(({ contextKind, ...attachment }) => ({
    ...attachment,
    ...(contextKind === "chat_history" ? { contextKind } : {}),
  }));

export const ReviewAttachmentContextLineSchema = z.object({
  oldLineNumber: z.number().int().positive().nullable(),
  newLineNumber: z.number().int().positive().nullable(),
  type: z.enum(["add", "remove", "context"]),
  content: z.string(),
});

export const ReviewAttachmentCommentSchema = z.object({
  filePath: z.string(),
  side: z.enum(["old", "new"]),
  lineNumber: z.number().int().positive(),
  body: z.string(),
  context: z.object({
    hunkHeader: z.string(),
    targetLine: ReviewAttachmentContextLineSchema,
    lines: z.array(ReviewAttachmentContextLineSchema),
  }),
});

export const ReviewAttachmentSchema = z.object({
  type: z.literal("review"),
  mimeType: z.literal("application/paseo-review"),
  cwd: z.string(),
  mode: z.enum(["uncommitted", "base", "all"]),
  baseRef: z.string().nullable().optional(),
  comments: z.array(ReviewAttachmentCommentSchema),
});

export const UploadedFileAttachmentSchema = z.object({
  type: z.literal("uploaded_file"),
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  path: z.string(),
});

export const AgentAttachmentSchema = z.discriminatedUnion("type", [
  ForgeChangeRequestAttachmentSchema,
  ForgeIssueAttachmentSchema,
  GitHubPrAttachmentSchema,
  GitHubIssueAttachmentSchema,
  TextAttachmentSchema,
  ReviewAttachmentSchema,
  UploadedFileAttachmentSchema,
]);

function normalizeAgentAttachments(input: unknown): AgentAttachment[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const normalized: AgentAttachment[] = [];
  for (const item of input) {
    const parsed = AgentAttachmentSchema.safeParse(item);
    if (parsed.success) {
      normalized.push(parsed.data);
    }
  }
  return normalized;
}

const AgentAttachmentsSchema = z.unknown().transform(normalizeAgentAttachments).optional();

export const ChangeRequestCheckoutSourceSchema = z.object({
  kind: z.literal("change_request"),
  forge: z.string().optional(),
  number: z.number().int().positive(),
  projectPath: z.string().optional(),
});

const ImageAttachmentSchema = z.object({
  data: z.string(), // base64 encoded image
  mimeType: z.string(), // e.g., "image/jpeg", "image/png"
});

export const ActiveTurnBehaviorSchema = z.enum(["interrupt", "steer", "queue"]);
export type ActiveTurnBehavior = z.infer<typeof ActiveTurnBehaviorSchema>;

// ============================================================================
// Agent RPCs (requestId-correlated)
// ============================================================================

const DirectorySyncRequestSchema = z.object({
  generation: z.string().optional(),
  afterSeq: z.number().int().nonnegative().optional(),
});

const DirectorySyncRemovalSchema = z.object({
  id: z.string(),
  seq: z.number().int().positive(),
});

const DirectorySyncMetadataSchema = z.object({
  generation: z.string(),
  headSeq: z.number().int().nonnegative(),
  mode: z.enum(["snapshot", "changes"]),
  reason: z
    .enum(["no_cursor", "generation_changed", "cursor_expired", "changes_too_large"])
    .optional(),
  removals: z.array(DirectorySyncRemovalSchema),
});

export const FetchAgentsRequestMessageSchema = z.object({
  type: z.literal("agent.list.request"),
  includeObserved: z.boolean().optional(),
  requestId: z.string(),
  scope: z.enum(["active"]).optional(),
  filter: AgentDirectoryFilterSchema.optional(),
  sort: z
    .array(
      z.object({
        key: z.enum(["status_priority", "created_at", "updated_at", "title"]),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .optional(),
  page: z
    .object({
      limit: z.number().int().positive().max(200),
      cursor: z.string().min(1).optional(),
    })
    .optional(),
  subscribe: z
    .object({
      subscriptionId: z.string().optional(),
    })
    .optional(),
  // COMPAT(directorySync): added in v0.3.x, remove optional after 2027-02-12.
  sync: DirectorySyncRequestSchema.optional(),
});

const WorkspaceStateBucketSchema = z.enum([
  "needs_input",
  "failed",
  "running",
  "attention",
  "done",
]);

export const FetchWorkspacesRequestMessageSchema = z.object({
  type: z.literal("workspace.list.request"),
  requestId: z.string(),
  filter: z
    .object({
      query: z.string().optional(),
      projectId: z.string().optional(),
      // Unused: accepted so older clients still parse, but the server does not filter on it.
      idPrefix: z.string().optional(),
    })
    .optional(),
  sort: z
    .array(
      z.object({
        key: z.enum(["status_priority", "activity_at", "name", "project_id"]),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .optional(),
  page: z
    .object({
      limit: z.number().int().positive().max(200),
      cursor: z.string().min(1).optional(),
    })
    .optional(),
  subscribe: z
    .object({
      subscriptionId: z.string().optional(),
    })
    .optional(),
  // COMPAT(directorySync): added in v0.3.x, remove optional after 2027-02-12.
  sync: DirectorySyncRequestSchema.optional(),
});

export const WorkspaceGetRequestMessageSchema = z.object({
  type: z.literal("workspace.get.request"),
  requestId: z.string(),
  workspaceId: z.string().min(1).max(256),
});

export const ProjectListRequestMessageSchema = z.object({
  type: z.literal("project.list.request"),
  requestId: z.string(),
  // COMPAT(directorySync): added in v0.3.x, remove optional after 2027-02-12.
  sync: DirectorySyncRequestSchema.optional(),
});

export const ShareResourceKindSchema = z.enum(["workspace", "project", "node", "agent"]);
// `people`: a direct share outside any group; the center keeps who accepted the invitation.
export const ShareAudienceSchema = z.enum(["group", "members", "people"]);
export const ShareStateSchema = z.enum(["pending", "accepted", "rejected", "revoked"]);

export const ShareGroupSchema = z.object({
  groupId: z.string().uuid(),
  name: z.string(),
  status: z.string(),
  myRole: z.string(),
});

const SharePresetSchema = z.enum(["viewer", "submitter", "collaborator", "operate"]);
export const SharePermissionSchema = SharePresetSchema.or(z.literal("custom"));
const accessLevel = z.enum(["disabled", "view", "edit"]);
export const CustomAccessSchema = z.strictObject({
  files: accessLevel,
  download: z.boolean(),
  agents: z.enum(["disabled", "own", "all"]),
  control: z.enum(["disabled", "own"]),
  create: z.boolean(),
  approve: z.boolean(),
  terminal: accessLevel,
  git: z.enum(["disabled", "view", "local", "push"]),
});
export type CustomAccess = z.infer<typeof CustomAccessSchema>;
export const ShareGrantSchema = z.union([
  SharePresetSchema,
  z.strictObject({ custom: CustomAccessSchema }),
]);
export type ShareGrant = z.infer<typeof ShareGrantSchema>;
export type SharePermission = z.infer<typeof SharePermissionSchema>;
export const AccessRuleSchema = z.object({
  subject: z.union([
    z.literal("everyone"),
    z.object({ group: z.string().uuid() }),
    z.object({ user: z.string().uuid() }),
    z.object({ device: z.string().uuid() }),
    z.object({ kind: z.enum(["web", "mobile", "desktop"]) }),
  ]),
  operation: z.enum(["read", "write", "terminal", "files", "download", "approve"]),
  shareId: z.string().uuid().nullable(),
  when: z.enum(["always", "night", "weekend"]),
  allow: z.boolean(),
});
export type AccessRule = z.infer<typeof AccessRuleSchema>;
const rules = z.array(AccessRuleSchema).max(64);
const TaskSubmitRequestSchema = z.object({
  type: z.literal("share.task.submit.request"),
  requestId: z.string(),
  prompt: z.string().min(1).max(16384),
  provider: z.enum(["codex", "claude"]),
  workspaceId: z.string().optional(),
});
const TaskListRequestSchema = z.object({
  type: z.literal("share.task.list.request"),
  requestId: z.string(),
});
const TaskSubmitResponseSchema = z.object({
  type: z.literal("share.task.submit.response"),
  payload: z.object({ requestId: z.string(), id: z.string() }),
});
const TaskListResponseSchema = z.object({
  type: z.literal("share.task.list.response"),
  payload: z.object({
    requestId: z.string(),
    tasks: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: AgentStatusSchema,
        createdAt: z.string().optional(),
      }),
    ),
  }),
});
const RulesListRequestSchema = z.object({
  type: z.literal("rules.list.request"),
  requestId: z.string(),
});
const RulesSetRequestSchema = z.object({
  type: z.literal("rules.set.request"),
  requestId: z.string(),
  rules,
});
const RecentDenialSchema = z.object({
  at: z.string(),
  method: z.string(),
  userId: z.string().uuid(),
  shareId: z.string().uuid(),
  displayName: z.string().nullish(),
  deviceName: z.string().nullish(),
});
export type RecentDenial = z.infer<typeof RecentDenialSchema>;
const RulesListResponseSchema = z.object({
  type: z.literal("rules.list.response"),
  payload: z.object({
    requestId: z.string(),
    rules,
    recentDenials: z.array(RecentDenialSchema).max(10).optional(),
  }),
});
const RulesSetResponseSchema = z.object({
  type: z.literal("rules.set.response"),
  payload: z.object({
    requestId: z.string(),
    rules,
    recentDenials: z.array(RecentDenialSchema).max(10).optional(),
  }),
});

export const ShareSettingSchema = z.object({
  resourceKind: ShareResourceKindSchema,
  resourceKey: z.string(),
  // Absent for a direct share (`audience: "people"`).
  groupId: z.string().uuid().nullable().optional(),
  permission: ShareGrantSchema,
  requiredDeviceId: z.string().uuid().nullish(),
  audience: ShareAudienceSchema,
  recipients: z.array(z.string().uuid()).default([]),
  displayName: z.string().nullable().optional(),
  projectName: z.string().nullable().optional(),
  settingId: z.string().uuid(),
  shareId: z.string().uuid().nullable().optional(),
  state: ShareStateSchema,
  code: z.string().nullable().optional(),
  missingRecipients: z.array(z.string().uuid()).default([]),
});

export const ShareListRequestSchema = z.object({
  type: z.literal("share.list.request"),
  requestId: z.string(),
});

export const ShareGroupsListRequestSchema = z.object({
  type: z.literal("share.groups.list.request"),
  requestId: z.string(),
});

export const ShareSetRequestSchema = z.object({
  type: z.literal("share.set.request"),
  requestId: z.string(),
  resourceKind: ShareResourceKindSchema,
  resourceKey: z.string(),
  // Omitted for a direct share (`audience: "people"`).
  groupId: z.string().uuid().optional(),
  permission: ShareGrantSchema,
  requiredDeviceId: z.string().uuid().nullish(),
  audience: ShareAudienceSchema,
  recipients: z.array(z.string().uuid()).default([]),
  displayName: z.string().optional(),
  projectName: z.string().optional(),
});

export const ShareRemoveRequestSchema = z.object({
  type: z.literal("share.remove.request"),
  requestId: z.string(),
  resourceKind: ShareResourceKindSchema,
  resourceKey: z.string(),
  // Omitted for the resource's direct share.
  groupId: z.string().uuid().optional(),
});

export const FetchAgentHistoryRequestMessageSchema = z.object({
  includeObserved: z.boolean().optional(),
  type: z.literal("agent.history.get.request"),
  requestId: z.string(),
  filter: AgentDirectoryFilterSchema.optional(),
  // A free-text filter over agent title, workspace name, branch, and project name.
  // Matching rows follow the requested sort and cursor pagination.
  search: z.string().optional(),
  sort: z
    .array(
      z.object({
        key: z.enum(["status_priority", "created_at", "updated_at", "title"]),
        direction: z.enum(["asc", "desc"]),
      }),
    )
    .optional(),
  page: z
    .object({
      limit: z.number().int().positive().max(200),
      cursor: z.string().min(1).optional(),
    })
    .optional(),
});

export const FetchRecentProviderSessionsRequestMessageSchema = z.object({
  type: z.literal("provider.sessions.recent.list.request"),
  requestId: z.string(),
  cwd: z.string().optional(),
  providers: z.array(z.string()).optional(),
  since: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
  query: z.string().optional(),
});

// Read-only paged preview of one native session. The host validates native identity and
// cut binding; browsing never creates, restores or activates a native writer.
export const FetchProviderSessionPreviewRequestMessageSchema = z.object({
  type: z.literal("provider.sessions.preview.get.request"),
  requestId: z.string(),
  providerId: z.string(),
  providerHandleId: z.string(),
  cwd: z.string(),
  /** Opaque continuation of the same fixed cut; omitted reads the newest page. */
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.number().int().positive().max(100).optional(),
});

export const FetchAgentRequestMessageSchema = z.object({
  type: z.literal("agent.get.request"),
  requestId: z.string(),
  /** Accepts full ID, unique prefix, or exact full title (server resolves). */
  agentId: z.string(),
});

export const AgentTimelineExportRequestMessageSchema = AgentTimelineExportOptionsSchema.extend({
  type: z.literal("agent.timeline.export.request"),
  requestId: z.string(),
  agentId: z.string(),
});
export type AgentTimelineExportRequestMessage = z.infer<
  typeof AgentTimelineExportRequestMessageSchema
>;

export const AgentTimelineExportCancelRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.export.cancel.request"),
  requestId: z.string(),
  agentId: z.string(),
  token: z.string(),
});
export type AgentTimelineExportCancelRequestMessage = z.infer<
  typeof AgentTimelineExportCancelRequestMessageSchema
>;
export const SendAgentMessageRequestSchema = z.object({
  type: z.literal("agent.message.send.request"),
  requestId: z.string(),
  /** Accepts full ID, unique prefix, or exact full title (server resolves). */
  agentId: z.string(),
  text: z.string(),
  messageId: z.string().optional(), // Client-provided ID for deduplication
  activeTurnBehavior: ActiveTurnBehaviorSchema.optional(),
  images: z.array(ImageAttachmentSchema).optional(),
  attachments: AgentAttachmentsSchema,
});

export const WaitForFinishRequestSchema = z.object({
  type: z.literal("agent.finish.wait.request"),
  requestId: z.string(),
  /** Accepts full ID, unique prefix, or exact full title (server resolves). */
  agentId: z.string(),
  timeoutMs: z.number().int().positive().optional(),
});

export const DaemonGetStatusRequestSchema = z.object({
  type: z.literal("daemon.get_status.request"),
  requestId: z.string(),
});

export const DaemonConfigReloadRequestSchema = z.object({
  type: z.literal("daemon.config.reload.request"),
  requestId: z.string(),
});

export const DiagnosticsRequestSchema = z.object({
  type: z.literal("diagnostics.request"),
  requestId: z.string(),
});

export const AgentTimelineAppendRequestSchema = z.object({
  type: z.literal("agent.timeline.append.request"),
  requestId: z.string(),
  agentId: z.string(),
  item: z.object({
    type: z.literal("plugin"),
    id: z.string(),
    kind: z.string(),
    version: z.number().int().positive(),
    data: JsonWireValueSchema,
  }),
});

export const AgentSkillOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("add"), name: z.string() }).strict(),
  z.object({ kind: z.literal("update"), name: z.string() }).strict(),
  z.object({ kind: z.literal("delete"), name: z.string() }).strict(),
]);
export type AgentSkillOperation = z.infer<typeof AgentSkillOperationSchema>;

export const AgentSkillsStatusSchema = z.object({
  state: z.enum(["not-installed", "up-to-date", "drift"]),
  ops: z.array(AgentSkillOperationSchema),
  available: z.array(z.string()),
  installed: z.array(z.string()),
  selection: AgentSkillSelectionSchema,
});
export type AgentSkillsStatus = z.infer<typeof AgentSkillsStatusSchema>;

export const AgentSkillsConfirmationSchema = z.object({ removals: z.array(z.string()) }).strict();

export const AgentSkillsSaveResultSchema = AgentSkillsStatusSchema.extend({
  confirmationRequired: AgentSkillsConfirmationSchema.nullable(),
});
export type AgentSkillsSaveResult = z.infer<typeof AgentSkillsSaveResultSchema>;

function agentSkillsRequest<const Type extends string>(type: Type) {
  return z.object({ type: z.literal(type), requestId: z.string() }).strict();
}

export const AgentSkillsGetStatusRequestSchema = agentSkillsRequest(
  "agent.skills.get_status.request",
);
export const AgentSkillsReconcileRequestSchema = agentSkillsRequest(
  "agent.skills.reconcile.request",
);
export const AgentSkillsUninstallRequestSchema = agentSkillsRequest(
  "agent.skills.uninstall.request",
);
export const AgentSkillsSaveSelectionRequestSchema = z
  .object({
    type: z.literal("agent.skills.save_selection.request"),
    requestId: z.string(),
    selection: AgentSkillSelectionSchema,
    confirmedRemovals: z.array(z.string()).optional(),
  })
  .strict();
export const AgentSkillsImportLegacySelectionRequestSchema = z
  .object({
    type: z.literal("agent.skills.import_legacy_selection.request"),
    requestId: z.string(),
    selection: AgentSkillSelectionSchema,
  })
  .strict();

export const GetDaemonConfigRequestMessageSchema = z.object({
  type: z.literal("daemon.config.get.request"),
  requestId: z.string(),
});

export const SetDaemonConfigRequestMessageSchema = z.object({
  type: z.literal("daemon.config.set.request"),
  requestId: z.string(),
  config: MutableDaemonConfigPatchSchema,
});

export const ReadProjectConfigRequestMessageSchema = z.object({
  type: z.literal("project.config.read.request"),
  requestId: z.string(),
  repoRoot: z.string(),
});

export const WriteProjectConfigRequestMessageSchema = z.object({
  type: z.literal("project.config.write.request"),
  requestId: z.string(),
  repoRoot: z.string(),
  config: PaseoConfigRawSchema,
  expectedRevision: PaseoConfigRevisionSchema.nullable(),
});

// ============================================================================
// Dictation Streaming (lossless, resumable)
// ============================================================================

export const DictationStreamStartMessageSchema = z.object({
  type: z.literal("dictation.stream.start"),
  dictationId: z.string(),
  format: z.string(), // e.g. "audio/pcm;rate=16000;bits=16"
});

export const DictationStreamChunkMessageSchema = z.object({
  type: z.literal("dictation.stream.chunk"),
  dictationId: z.string(),
  seq: z.number().int().nonnegative(),
  audio: z.string(), // base64 encoded chunk
  format: z.string(), // e.g. "audio/pcm;rate=16000;bits=16"
});

export const DictationStreamFinishMessageSchema = z.object({
  type: z.literal("dictation.stream.finish"),
  dictationId: z.string(),
  finalSeq: z.number().int().nonnegative(),
});

export const DictationStreamCancelMessageSchema = z.object({
  type: z.literal("dictation.stream.cancel"),
  dictationId: z.string(),
});

const GitSetupOptionsSchema = z.object({
  baseBranch: z.string().optional(),
  createNewBranch: z.boolean().optional(),
  newBranchName: z.string().optional(),
  createWorktree: z.boolean().optional(),
  worktreeSlug: z.string().optional(),
  refName: z.string().min(1).optional(),
  action: z.enum(["branch-off", "checkout"]).optional(),
  checkoutSource: ChangeRequestCheckoutSourceSchema.optional(),
  // COMPAT(githubPrNumber): legacy GitHub checkout input retained when
  // checkoutSource shipped in v0.2.0-beta.1. Remove after 2027-01-17 once the
  // supported client floor is >= v0.2.0.
  githubPrNumber: z.number().int().positive().optional(),
});

export type GitSetupOptions = z.infer<typeof GitSetupOptionsSchema>;

export const CreateAgentWorktreeTargetSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("branch-off"),
    newBranch: z.string().min(1),
    base: z.string().min(1).optional(),
  }),
  z.object({
    mode: z.literal("checkout-branch"),
    branch: z.string().min(1),
  }),
  z.object({
    mode: z.literal("checkout-pr"),
    prNumber: z.number().int().positive(),
  }),
]);

export const CreateAgentRequestMessageSchema = z.object({
  type: z.literal("agent.create.request"),
  // Creation receipts use the canonical Ait operation name.
  idempotencyKey: z.string().min(1).max(512).optional(),
  config: AgentSessionConfigSchema,
  modelPreset: ModelPresetSelectionSchema.extend({
    baseFeatureValues: z.record(z.string(), z.unknown()),
    baseThinkingOptionId: z.string().nullable().optional(),
  }).optional(),
  env: z.record(z.string(), z.string()).optional(),
  workspaceId: z.string().optional(),
  // Optional caller context lets managed CLI invocations use the same daemon-owned
  // workspace and parentage policy as agent-scoped MCP creation.
  callerAgentId: z.string().optional(),
  worktreeName: z.string().optional(),
  initialPrompt: z.string().optional(),
  clientMessageId: z.string().optional(),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  images: z.array(ImageAttachmentSchema).optional(),
  attachments: AgentAttachmentsSchema,
  git: GitSetupOptionsSchema.optional(),
  worktree: CreateAgentWorktreeTargetSchema.optional(),
  autoArchive: z.boolean().optional(),
  labels: z.record(z.string(), z.string()).default({}),
  requestId: z.string(),
});

/** Resource IDs are optional on creation; supplied IDs retain their identity on replay. */
export const AgentCreateRequestSchema = CreateAgentRequestMessageSchema.extend({
  type: z.literal("agent.create.request"),
  agentId: z.uuid().optional(),
  attachments: z.array(AgentAttachmentSchema).optional(),
  subscribe: z.boolean().optional(),
});

export const WorkspaceInitialAgentSchema = AgentCreateRequestSchema.omit({
  type: true,
  requestId: true,
  idempotencyKey: true,
  subscribe: true,
  workspaceId: true,
  worktree: true,
  worktreeName: true,
  git: true,
});

export const CreationSubscribeRequestSchema = z.object({
  type: z.literal("creation.subscribe.request"),
  requestId: z.string(),
  kind: z.enum(["workspace", "agent"]),
  idempotencyKey: z.string().min(1).max(512),
  subscribe: z.boolean().optional(),
});

export const ListProviderModelsRequestMessageSchema = z.object({
  type: z.literal("provider.models.list.request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const ListProviderModesRequestMessageSchema = z.object({
  type: z.literal("provider.modes.list.request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const ListAvailableProvidersRequestMessageSchema = z.object({
  type: z.literal("provider.available.list.request"),
  requestId: z.string(),
});

export const GetProvidersSnapshotRequestMessageSchema = z.object({
  type: z.literal("provider.snapshot.get.request"),
  cwd: z.string().optional(),
  // COMPAT(compactProviderSnapshots): old daemons ignore this field and return a full snapshot.
  ifNoneMatch: z.string().optional(),
  requestId: z.string(),
});

export const RefreshProvidersSnapshotRequestMessageSchema = z.object({
  type: z.literal("provider.snapshot.refresh.request"),
  cwd: z.string().optional(),
  providers: z.array(AgentProviderSchema).optional(),
  requestId: z.string(),
});

const ModelConnectionSchema = z.object({
  api: z
    .enum([
      "openai-completions",
      "openai-responses",
      "deepseek",
      "anthropic-messages",
      "azure-openai-responses",
      "google-generative-ai",
      "google-vertex",
      "bedrock-converse-stream",
    ])
    .optional(),
  additionalModels: z.array(z.string()).optional(),
  name: z.string(),
  baseUrl: z.string(),
});

const ModelConnectionInputSchema = ModelConnectionSchema.extend({
  apiKey: z.string(),
  // Supplying a model explicitly opts into manual configuration.
  model: z.string().optional(),
});

export const ProviderConnectionRequestMessageSchema = z.object({
  type: z.literal("provider.connection.request"),
  provider: AgentProviderSchema,
  requestId: z.string(),
  action: z.discriminatedUnion("type", [
    z.object({ type: z.literal("list") }),
    z.object({
      type: z.literal("save"),
      connection: ModelConnectionInputSchema,
      // Omit for a new provider. Editing requires its current immutable binding id.
      replaceId: z.string().optional(),
    }),
    z.object({ type: z.literal("test"), connection: ModelConnectionInputSchema }),
    z.object({ type: z.literal("refresh"), id: z.string() }),
    z.object({ type: z.literal("delete"), id: z.string() }),
  ]),
});

export type ProviderConnectionAction = z.infer<
  typeof ProviderConnectionRequestMessageSchema
>["action"];

export const ProviderDiagnosticRequestMessageSchema = z.object({
  type: z.literal("provider.diagnostic.request"),
  provider: AgentProviderSchema,
  requestId: z.string(),
});

/** Preset requests share one shape: the provider, plus an optional working directory. */
export const ProviderPresetsDescribeRequestMessageSchema = z.object({
  type: z.literal("provider.presets.describe.request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const ProviderPresetsListRequestMessageSchema = z.object({
  type: z.literal("provider.presets.list.request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const ProviderPresetsSaveRequestMessageSchema = z.object({
  type: z.literal("provider.presets.save.request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  preset: ProviderPresetSchema,
  /** Name of the record being edited, so renaming replaces it instead of adding another. */
  original: z.string().min(1).max(256).optional(),
  requestId: z.string(),
});

export const ProviderPresetsDeleteRequestMessageSchema = z.object({
  type: z.literal("provider.presets.delete.request"),
  provider: AgentProviderSchema,
  cwd: z.string().optional(),
  name: z.string().min(1).max(256),
  requestId: z.string(),
});

export const ProviderUsageListRequestMessageSchema = z.object({
  type: z.literal("provider.usage.list.request"),
  agentId: z.string().optional(),
  providerId: z.string().min(1).max(256).optional(),
  forceRefresh: z.boolean().optional(),
  requestId: z.string(),
});

export const ProviderUsageGetRequestMessageSchema = z.object({
  type: z.literal("provider.usage.get.request"),
  providerId: z.string().min(1).max(4096),
  model: z.string().min(1).max(4096).optional(),
  cwd: z.string().min(1).max(4096).optional(),
  agentId: z.string().min(1).max(4096).optional(),
  requestId: z.string(),
});

export const AgentStatisticsRequestMessageSchema = z.object({
  type: z.literal("agent.statistics.get.request"),
  agentId: z.string().min(1),
  requestId: z.string(),
});

export const UsageLedgerGroupSchema = z.enum(["provider", "model", "source", "outcome", "day"]);

// `from` is inclusive and `to` exclusive, both Unix ms (UTC). The host rejects an empty or
// inverted range, a range above 400 days and repeated groups.
export const ProviderUsageLedgerRequestMessageSchema = z.object({
  type: z.literal("provider.usage.ledger.request"),
  from: z.number().int(),
  to: z.number().int(),
  groupBy: z.array(UsageLedgerGroupSchema).min(1),
  requestId: z.string(),
});

export const ResumeAgentRequestMessageSchema = z.object({
  type: z.literal("agent.resume.request"),
  handle: AgentPersistenceHandleSchema,
  overrides: AgentSessionConfigSchema.partial().optional(),
  requestId: z.string(),
});

export const ImportAgentRequestMessageSchema = z.object({
  type: z.literal("agent.import.request"),
  provider: AgentProviderSchema.optional(),
  providerId: z.string().optional(),
  sessionId: z.string().optional(),
  providerHandleId: z.string().optional(),
  cwd: z.string().optional(),
  workspaceId: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  requestId: z.string(),
});

export const RefreshAgentRequestMessageSchema = z.object({
  type: z.literal("agent.refresh.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const CancelAgentRequestMessageSchema = z.object({
  type: z.literal("agent.cancel.request"),
  agentId: z.string(),
  keepQueue: z.boolean().optional(),
  requestId: z.string().optional(),
});

export const UpdateAgentQueueRequestMessageSchema = z.object({
  type: z.literal("agent.queue.update.request"),
  requestId: z.string(),
  agentId: z.string(),
  messageId: z.string(),
  action: AgentQueueUpdateActionSchema,
  text: z.string().optional(),
});
export type UpdateAgentQueueRequestMessage = z.infer<typeof UpdateAgentQueueRequestMessageSchema>;

export const RestartServerRequestMessageSchema = z.object({
  type: z.literal("server.restart.request"),
  reason: z.string().optional(),
  requestId: z.string(),
});

export const ShutdownServerRequestMessageSchema = z.object({
  type: z.literal("server.shutdown.request"),
  requestId: z.string(),
});

export const DaemonUpdateRequestMessageSchema = z.object({
  type: z.literal("daemon.update.request"),
  requestId: z.string(),
});

export const AgentTimelineCursorSchema = z.object({
  epoch: z.string(),
  seq: z.number().int().nonnegative(),
});

export const FetchAgentTimelineRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.get.request"),
  agentId: z.string(),
  requestId: z.string(),
  direction: z.enum(["tail", "before", "after"]).optional(),
  cursor: AgentTimelineCursorSchema.optional(),
  // 0 means "all matching rows for this query window".
  limit: z.number().int().nonnegative().optional(),
  // Default should be projected for app timeline loading.
  projection: z.enum(["projected", "canonical"]).optional(),
  // Allow the client to merge this bounded page outside its contiguous loaded range.
  mergeWindow: z.boolean().optional(),
  // Return committed history promptly; historyNeedsRefresh requests native revalidation.
  allowCached: z.boolean().optional(),
});

export const AgentTimelineSearchRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.search.request"),
  agentId: z.string(),
  requestId: z.string(),
  query: z.string(),
  cursor: z.number().int().nonnegative().optional(),
});

export const AgentTimelineListPromptsRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.list_prompts.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const SubagentListRequestMessageSchema = z.object({
  type: z.literal("agent.subagents.list.request"),
  parentAgentId: z.string(),
  subagentId: z.string().optional(),
  requestId: z.string(),
});

export const SubagentGuideRequestMessageSchema = z.object({
  type: z.literal("agent.subagents.guide.request"),
  parentAgentId: z.string(),
  childAgentId: z.string(),
  message: z
    .string()
    .refine(
      (message) =>
        message.trim().length > 0 && new TextEncoder().encode(message).byteLength <= 65536,
    ),
  expectedRevision: z.number().int().nonnegative().optional(),
  requestId: z.string(),
});

export const SubagentStopRequestMessageSchema = z.object({
  type: z.literal("agent.subagents.stop.request"),
  parentAgentId: z.string(),
  childAgentId: z.string(),
  expectedRevision: z.number().int().nonnegative().optional(),
  requestId: z.string(),
});

export const ProviderSubagentListRequestMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.list.request"),
  parentAgentId: z.string(),
  requestId: z.string(),
});

export const ProviderSubagentTimelineRequestMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.timeline.get.request"),
  parentAgentId: z.string(),
  subagentId: z.string(),
  requestId: z.string(),
  direction: z.enum(["tail", "before", "after"]).optional(),
  cursor: AgentTimelineCursorSchema.optional(),
  limit: z.number().int().nonnegative().optional(),
});

export const SetAgentTimelineSubscriptionRequestMessageSchema = z.object({
  type: z.literal("agent.timeline.set_subscription.request"),
  agentIds: z.array(z.string()),
  requestId: z.string(),
});

export const AgentForkContextRequestMessageSchema = z.object({
  type: z.literal("agent.fork_context.request"),
  agentId: z.string(),
  boundaryCursor: AgentTimelineCursorSchema.optional(),
  boundaryMessageId: z.string().optional(),
  requestId: z.string(),
});

export const AgentContextCompactRequestMessageSchema = z.object({
  type: z.literal("agent.context.compact.request"),
  cwd: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable(),
  context: z.string(),
  requestId: z.string(),
});

export const SetAgentModeRequestMessageSchema = z.object({
  type: z.literal("agent.mode.set.request"),
  agentId: z.string(),
  modeId: z.string(),
  requestId: z.string(),
});

const AgentActionResponsePayloadSchema = z.object({
  requestId: z.string(),
  agentId: z.string(),
  accepted: z.boolean(),
  error: z.string().nullable(),
  notice: AgentProviderNoticeSchema.nullable().optional(),
});

/** Desired configuration is applied on the next turn; native mode is the live writer's report. */
export const AgentConfigSetResultSchema = AgentActionResponsePayloadSchema.extend({
  appliesTo: z.literal("next_turn").nullable().optional(),
  configuredModeId: z.string().nullable().optional(),
  nativeModeId: z.string().nullable().optional(),
});

export const SelectAgentModelPresetRequestSchema = z.object({
  type: z.literal("agent.model_preset.select.request"),
  agentId: z.string(),
  name: z.string().min(1).max(256),
  source: z.enum(["ait", "global", "project"]),
  requestId: z.string(),
});

export const SelectAgentModelPresetResponseSchema = z.object({
  type: z.literal("agent.model_preset.select.response"),
  payload: AgentActionResponsePayloadSchema,
});

export const AgentModelPresetContextRequestSchema = z.object({
  type: z.literal("agent.model_preset.context.request"),
  agentId: z.string(),
  requestId: z.string(),
});
export const AgentModelPresetContextResponseSchema = z.object({
  type: z.literal("agent.model_preset.context.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    provider: z.string(),
    presets: z.array(ProviderPresetEntrySchema),
    selectedAvailable: z.boolean(),
    selectedModelPreset: ModelPresetSelectionSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const SetAgentModeResponseMessageSchema = z.object({
  type: z.literal("agent.mode.set.response"),
  payload: AgentConfigSetResultSchema,
});

export const SetAgentModelRequestMessageSchema = z.object({
  type: z.literal("agent.model.set.request"),
  agentId: z.string(),
  modelId: z.string().nullable(),
  requestId: z.string(),
});

export const SetAgentModelResponseMessageSchema = z.object({
  type: z.literal("agent.model.set.response"),
  payload: AgentConfigSetResultSchema,
});

export const SetAgentThinkingRequestMessageSchema = z.object({
  type: z.literal("agent.thinking.set.request"),
  agentId: z.string(),
  thinkingOptionId: z.string().nullable(),
  requestId: z.string(),
});

export const SetAgentThinkingResponseMessageSchema = z.object({
  type: z.literal("agent.thinking.set.response"),
  payload: AgentConfigSetResultSchema,
});

export const SetAgentFeatureRequestMessageSchema = z.object({
  type: z.literal("agent.feature.set.request"),
  agentId: z.string(),
  featureId: z.string(),
  value: z.unknown(),
  requestId: z.string(),
});

export const SetAgentFeatureResponseMessageSchema = z.object({
  type: z.literal("agent.feature.set.response"),
  payload: AgentConfigSetResultSchema,
});

/**
 * Every agent-config value a client can change in one shot. Each field is
 * optional and an omitted field is left alone; `null` on model and thinking
 * clears them, matching the single-field RPCs above.
 */
export const AgentConfigApplySchema = z.object({
  modelId: z.string().nullable().optional(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  featureValues: z.record(z.string(), z.unknown()).optional(),
});

export type AgentConfigApply = z.infer<typeof AgentConfigApplySchema>;

/**
 * Applies a whole config bundle to one agent. The four single-field RPCs above
 * stay for individual control edits. One request prevents client interruption
 * and other mutations from interleaving between bundle steps; provider-level
 * rejection can still leave earlier steps applied.
 */
export const AgentConfigApplyRequestMessageSchema = z.object({
  type: z.literal("agent.config.apply.request"),
  agentId: z.string(),
  config: AgentConfigApplySchema,
  requestId: z.string(),
});

export const AgentConfigApplyResponseMessageSchema = z.object({
  type: z.literal("agent.config.apply.response"),
  payload: AgentConfigSetResultSchema,
});

export const AgentDetachRequestMessageSchema = z.object({
  type: z.literal("agent.detach.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const AgentDetachResponseMessageSchema = z.object({
  type: z.literal("agent.detach.response"),
  payload: AgentActionResponsePayloadSchema,
});

export const AgentRewindModeSchema = z.enum(["conversation", "files", "both"]);

export const AgentRewindRequestMessageSchema = z.object({
  type: z.literal("agent.rewind.request"),
  agentId: z.string(),
  messageId: z.string(),
  mode: AgentRewindModeSchema,
  requestId: z.string(),
});

export const AgentRewindResponseMessageSchema = z.object({
  type: z.literal("agent.rewind.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    ok: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const UpdateAgentResponseMessageSchema = z.object({
  type: z.literal("agent.update.response"),
  payload: AgentActionResponsePayloadSchema,
});

export const ProjectRenameResponsePayloadSchema = z.object({
  requestId: z.string(),
  projectId: z.string(),
  accepted: z.boolean(),
  customName: z.string().nullable(),
  error: z.string().nullable(),
});

export const ProjectRenameResponseSchema = z.object({
  type: z.literal("project.rename.response"),
  payload: ProjectRenameResponsePayloadSchema,
});

export const ProjectIconSetResponseSchema = z.object({
  type: z.literal("project.icon.set.response"),
  payload: z.object({
    requestId: z.string(),
    projectId: z.string(),
    accepted: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const ProjectRemoveResponsePayloadSchema = z.object({
  requestId: z.string(),
  projectId: z.string(),
  accepted: z.boolean(),
  removedWorkspaceIds: z.array(z.string()).default([]),
  error: z.string().nullable(),
});

export const ProjectRemoveResponseSchema = z.object({
  type: z.literal("project.remove.response"),
  payload: ProjectRemoveResponsePayloadSchema,
});

export const WorkspaceTitleSetResponsePayloadSchema = z.object({
  requestId: z.string(),
  workspaceId: z.string(),
  accepted: z.boolean(),
  title: z.string().nullable(),
  error: z.string().nullable(),
});

export const WorkspaceTitleSetResponseSchema = z.object({
  type: z.literal("workspace.title.set.response"),
  payload: WorkspaceTitleSetResponsePayloadSchema,
});

export const WorkspacePinSetResponsePayloadSchema = z.object({
  requestId: z.string(),
  workspaceId: z.string(),
  accepted: z.boolean(),
  pinnedAt: z.string().nullable(),
  error: z.string().nullable(),
});

export const WorkspacePinSetResponseSchema = z.object({
  type: z.literal("workspace.pin.set.response"),
  payload: WorkspacePinSetResponsePayloadSchema,
});

export const WorkspaceRecoveryStateSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("recoverable"),
    workspaceId: z.string(),
    workspaceName: z.string(),
    action: z.string(),
    branch: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("unavailable"),
    workspaceId: z.string(),
    reason: z.string(),
    message: z.string(),
  }),
]);

export const WorkspaceRecoveryInspectResponseSchema = z.object({
  type: z.literal("workspace.recovery.inspect.response"),
  payload: z.object({
    requestId: z.string(),
    state: WorkspaceRecoveryStateSchema,
  }),
});

export const WorkspaceRecoveryRestoreResponseSchema = z.object({
  type: z.literal("workspace.recovery.restore.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    accepted: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const SetVoiceModeResponseMessageSchema = z.object({
  type: z.literal("voice.mode.set.response"),
  payload: z.object({
    requestId: z.string(),
    enabled: z.boolean(),
    agentId: z.string().nullable(),
    accepted: z.boolean(),
    error: z.string().nullable(),
    reasonCode: z.string().optional(),
    retryable: z.boolean().optional(),
    missingModelIds: z.array(z.string()).optional(),
  }),
});

export const AgentPermissionResponseMessageSchema = z.object({
  type: z.literal("agent.permission.resolve.request"),
  agentId: z.string(),
  requestId: z.string(),
  response: AgentPermissionResponseSchema,
  requestingAgentId: z.string().min(1).optional(),
});

const CheckoutErrorCodeSchema = z.enum([
  "NOT_GIT_REPO",
  "NOT_ALLOWED",
  "MERGE_CONFLICT",
  "UNKNOWN",
]);

const CheckoutErrorSchema = z.object({
  code: CheckoutErrorCodeSchema,
  message: z.string(),
});

const CheckoutDiffCompareSchema = z.object({
  // "all" is the merge base against the working tree; hosts advertise it as checkoutDiffAll.
  mode: z.enum(["uncommitted", "base", "all"]),
  baseRef: z.string().optional(),
  ignoreWhitespace: z.boolean().optional(),
});

export const CheckoutStatusRequestSchema = z.object({
  type: z.literal("checkout.status.get.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const SubscribeCheckoutDiffRequestSchema = z.object({
  type: z.literal("checkout.diff.subscribe.request"),
  subscriptionId: z.string().optional(),
  cwd: z.string(),
  compare: CheckoutDiffCompareSchema,
  requestId: z.string(),
});

export const CheckoutDiffGetRequestSchema = z.object({
  type: z.literal("checkout.diff.get.request"),
  cwd: z.string(),
  compare: CheckoutDiffCompareSchema,
  requestId: z.string(),
});

export const UnsubscribeCheckoutDiffRequestSchema = z.object({
  type: z.literal("checkout.diff.unsubscribe.request"),
  subscriptionId: z.string(),
});

export const CheckoutCommitRequestSchema = z.object({
  type: z.literal("checkout.commit.request"),
  cwd: z.string(),
  message: z.string().optional(),
  addAll: z.boolean().optional(),
  requestId: z.string(),
});

export const CheckoutMergeRequestSchema = z.object({
  type: z.literal("checkout.merge.request"),
  cwd: z.string(),
  baseRef: z.string().optional(),
  strategy: z.enum(["merge", "squash"]).optional(),
  requireCleanTarget: z.boolean().optional(),
  requestId: z.string(),
});

export const CheckoutMergeFromBaseRequestSchema = z.object({
  type: z.literal("checkout.merge_from_base.request"),
  cwd: z.string(),
  baseRef: z.string().optional(),
  requireCleanTarget: z.boolean().optional(),
  requestId: z.string(),
});

export const CheckoutResetWorkspaceRequestSchema = z.object({
  type: z.literal("checkout.reset_workspace.request"),
  cwd: z.string(),
  workspaceId: z.string(),
  initialBranch: z.string(),
  requestId: z.string(),
});

export const CheckoutPullRequestSchema = z.object({
  type: z.literal("checkout.pull.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const CheckoutSetBaseRequestSchema = z.object({
  type: z.literal("checkout.set_base.request"),
  cwd: z.string(),
  baseRef: z.string(),
  // The workspace at `cwd`; its record keeps the base for a later restore.
  workspaceId: z.string().optional(),
  requestId: z.string(),
});

export const CheckoutRebaseRequestSchema = z.object({
  type: z.literal("checkout.rebase.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const CheckoutPushRequestSchema = z.object({
  type: z.literal("checkout.push.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const CheckoutRefreshRequestSchema = z.object({
  type: z.literal("checkout.refresh.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const CheckoutDiscardChangesRequestSchema = z.object({
  type: z.literal("checkout.discard_changes.request"),
  cwd: z.string(),
  paths: z.array(z.string()).min(1),
  requestId: z.string(),
});

export const CheckoutPrCreateRequestSchema = z.object({
  type: z.literal("checkout.pr.create.request"),
  cwd: z.string(),
  title: z.string().optional(),
  body: z.string().optional(),
  baseRef: z.string().optional(),
  requestId: z.string(),
});

export const CheckoutPrUpdateRequestSchema = z.object({
  type: z.literal("checkout.pr.update.request"),
  cwd: z.string(),
  expectedUrl: z.string().min(1),
  action: z.enum(["ready", "close"]),
  requestId: z.string(),
});

export const CheckoutPrMergeRequestSchema = z.object({
  type: z.literal("checkout.pr.merge.request"),
  cwd: z.string(),
  expectedUrl: z.string().min(1).optional(),
  mergeMethod: z.enum(["merge", "squash", "rebase"]),
  requestId: z.string(),
});

export const CheckoutForgeSetAutoMergeRequestSchema = z.object({
  type: z.literal("checkout.forge.set_auto_merge.request"),
  cwd: z.string(),
  enabled: z.boolean(),
  mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
  requestId: z.string(),
});

// COMPAT(githubAutoMergeRpc): legacy RPC retained when
// checkout.forge.set_auto_merge.* shipped in v0.2.0-beta.1. Stop serving and
// consuming it after 2027-01-17 once client and daemon floors are >= v0.2.0.
export const CheckoutGithubSetAutoMergeRequestSchema = z.object({
  type: z.literal("checkout.github.set_auto_merge.request"),
  cwd: z.string(),
  enabled: z.boolean(),
  mergeMethod: z.enum(["merge", "squash", "rebase"]).optional(),
  requestId: z.string(),
});

const CheckoutCommitFileSchema = z.object({
  path: z.string(),
  additions: z.number(),
  deletions: z.number(),
  status: z.enum(["added", "modified", "deleted", "renamed"]).optional(),
});

const CheckoutCommitSchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  subject: z.string(),
  authorName: z.string(),
  authorDate: z.string(), // ISO 8601
  isOnRemote: z.boolean(), // false = local-only (unpushed)
  // COMPAT(commitBaseClassification): added in v0.2.0, remove optional after 2027-01-23.
  isOnBase: z.boolean().optional(),
  files: z.array(CheckoutCommitFileSchema),
});

export const CheckoutCommitsListRequestSchema = z.object({
  type: z.literal("checkout.commits.list.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const CheckoutCommitFileDiffRequestSchema = z.object({
  type: z.literal("checkout.commits.file_diff.request"),
  cwd: z.string(),
  sha: z.string(),
  path: z.string(),
  requestId: z.string(),
});

const GitHubRepoSegmentSchema = z.string().regex(/^[A-Za-z0-9._-]+$/);

const CheckoutCheckDetailsRequestPayloadSchema = z.object({
  part: z.enum(["overview", "log"]).optional(),
  cwd: z.string(),
  // GitHub addresses check runs by owner/name. GitLab resolves the project from
  // cwd and omits these GitHub-only single-segment fields.
  repoOwner: GitHubRepoSegmentSchema.optional(),
  repoName: GitHubRepoSegmentSchema.optional(),
  // Permanently optional: a check addressed only by workflowRunId (Gitea
  // Actions runs carry no check-run id) is fetchable. Callers send at least one
  // of checkRunId/workflowRunId; the gated forge RPC only reaches daemons that
  // understand this.
  checkRunId: z.number().int().positive().optional(),
  workflowRunId: z.number().int().positive().optional(),
  // Permanent forge-routing field, optional because only some forges need it:
  // GitLab routes check details to the MR's head pipeline; Gitea-family adapters
  // resolve the PR head SHA by number, including after merge/close. GitHub
  // ignores it.
  changeRequestNumber: z.number().int().positive().optional(),
  requestId: z.string(),
});

export const CheckoutForgeGetCheckDetailsRequestSchema =
  CheckoutCheckDetailsRequestPayloadSchema.extend({
    type: z.literal("checkout.forge.get_check_details.request"),
  });

// COMPAT(githubCheckDetailsRpc): legacy RPC retained when
// checkout.forge.get_check_details.* shipped in v0.2.0-beta.1. Stop serving
// and consuming it after 2027-01-17 once client and daemon floors are >= v0.2.0.
export const CheckoutGithubGetCheckDetailsRequestSchema =
  CheckoutCheckDetailsRequestPayloadSchema.extend({
    type: z.literal("checkout.github.get_check_details.request"),
  });

export const CheckoutPrStatusRequestSchema = z.object({
  type: z.literal("checkout.pr.status.request"),
  cwd: z.string(),
  preferCached: z.boolean().optional(),
  requestId: z.string(),
});

const ReviewTargetSchema = z.object({
  prNumber: z.number().int().positive().optional(),
  cwd: z.string(),
  expectedUrl: z.string().min(1),
  headSha: z.string().min(1),
  requestId: z.string(),
});

export const CheckoutGithubBrowseRequestSchema = z.object({
  type: z.literal("checkout.github.browse.request"),
  requestId: z.string(),
  cwd: z.string(),
  cacheOnly: z.boolean().optional(),
  action: z.enum(["list", "detail", "identity", "budget", "watch", "choices", "commits"]),
  headSha: z.string().optional(),
  field: z.enum(["reviewers", "assignees", "labels"]).optional(),
  query: z.string().optional(),
  cursor: z.string().optional(),
  url: z.string().optional(),
  watcher: z.string().optional(),
  kind: z.enum(["issue", "pr"]),
  filter: z.enum(["all", "assigned", "authored", "review"]).optional(),
  label: z.string().optional(),
  number: z.number().int().positive().optional(),
});
export const CheckoutGithubChangeRequestSchema = z.object({
  prNumber: z.number().int().positive().optional(),
  method: z.enum(["MERGE", "REBASE", "SQUASH"]).optional(),
  headline: z.string().optional(),
  type: z.literal("checkout.github.change.request"),
  requestId: z.string(),
  cwd: z.string(),
  expectedUrl: z.string(),
  headSha: z.string().optional(),
  baseSha: z.string().optional(),
  action: z.enum([
    "merge",
    "ready",
    "updateBranch",
    "autoMerge",
    "cancelAutoMerge",
    "deleteHead",
    "reopen",
    "assignIssue",
    "comment",
    "description",
    "labels",
    "assignees",
    "reviewers",
    "reply",
    "resolve",
    "unresolve",
    "react",
    "viewed",
    "unviewed",
    "inline",
    "review",
  ]),
  number: z.number().positive().int().optional(),
  body: z.string().optional(),
  names: z.array(z.string()).optional(),
  addNames: z.array(z.string()).optional(),
  removeNames: z.array(z.string()).optional(),
  originalBody: z.string().optional(),
  target: z.string().optional(),
  reaction: z.string().optional(),
  path: z.string().optional(),
  event: z.enum(["APPROVE", "COMMENT", "REQUEST_CHANGES"]).optional(),
  comments: z
    .array(
      z.object({
        path: z.string(),
        line: z.number().positive().int(),
        side: z.enum(["LEFT", "RIGHT"]),
        startLine: z.number().positive().int().optional(),
        body: z.string(),
      }),
    )
    .optional(),
});
export const GithubAccountRequestSchema = z.object({
  type: z.literal("github.account.request"),
  requestId: z.string(),
});
export const WorkspacePrFollowSetRequestSchema = z.object({
  type: z.literal("workspace.pr_follow.set.request"),
  requestId: z.string(),
  workspaceId: z.string(),
  mode: PrFollowSchema.nullable().optional(),
  agentId: z.string().optional(),
  cancelArchive: z.boolean().optional(),
});
export const CheckoutPrDiffRequestSchema = ReviewTargetSchema.extend({
  type: z.literal("checkout.pr.diff.request"),
  baseSha: z.string().min(1),
  path: z.string().min(1).optional(),
});

export const CheckoutPrRerunRequestSchema = ReviewTargetSchema.extend({
  type: z.literal("checkout.pr.rerun.request"),
  runId: z.number().int().positive(),
  jobId: z.number().int().positive().optional(),
});

export const PullRequestTimelineRequestSchema = z.object({
  type: z.literal("checkout.pr.timeline.request"),
  cacheOnly: z.boolean().optional(),
  cwd: z.string(),
  prNumber: z.number(),
  repoOwner: z.string(),
  repoName: z.string(),
  requestId: z.string(),
});

export const ValidateBranchRequestSchema = z.object({
  type: z.literal("checkout.branch.validate.request"),
  cwd: z.string(),
  branchName: z.string(),
  requestId: z.string(),
});

export const CheckoutSwitchBranchRequestSchema = z.object({
  type: z.literal("checkout.branch.switch.request"),
  cwd: z.string(),
  branch: z.string(),
  requestId: z.string(),
});

export const CheckoutRenameBranchRequestSchema = z.object({
  type: z.literal("checkout.rename_branch.request"),
  cwd: z.string(),
  branch: z.string(),
  requestId: z.string(),
});

export const StashSaveRequestSchema = z.object({
  type: z.literal("checkout.stash.save.request"),
  cwd: z.string(),
  /** Branch name to tag the stash with for later identification. */
  branch: z.string().optional(),
  requestId: z.string(),
});

export const StashPopRequestSchema = z.object({
  type: z.literal("checkout.stash.pop.request"),
  cwd: z.string(),
  /** Zero-based index from stash_list_response. */
  stashIndex: z.number().int().min(0),
  requestId: z.string(),
});

export const StashListRequestSchema = z.object({
  type: z.literal("checkout.stash.list.request"),
  cwd: z.string(),
  /** If true, only return paseo-created stashes. Default true. */
  paseoOnly: z.boolean().optional(),
  requestId: z.string(),
});

export const BranchSuggestionsRequestSchema = z.object({
  type: z.literal("checkout.branch.suggestions.request"),
  cwd: z.string(),
  query: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  requestId: z.string(),
});

export const GitHubSearchItemSchema = z.object({
  kind: z.enum(["issue", "pr"]),
  forge: z.string().optional(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.string(),
  body: z.string().nullable(),
  labels: z.array(z.string()),
  projectPath: z.string().optional(),
  baseRefName: z.string().nullable().optional(),
  headRefName: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
  // Author and diff size, sent by daemons that list them. A change request's three counts
  // arrive together or not at all; GitLab lists none.
  author: z.string().optional(),
  authorAvatarUrl: z.string().optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  changedFiles: z.number().optional(),
  // Whether a change request is a draft, sent by daemons that list it.
  isDraft: z.boolean().optional(),
});

export const ForgeSearchItemSchema = GitHubSearchItemSchema.extend({
  kind: z.enum(["issue", "change_request"]),
});

// COMPAT(githubSearchKind): legacy GitHub kind aliases retained when neutral
// forge search shipped in v0.2.0-beta.1. Remove after 2027-01-17 together with
// the legacy github.search.request RPC.
export const ForgeSearchKindSchema = z.enum([
  "issue",
  "change_request",
  "github-issue",
  "github-pr",
  "pr",
]);

export const GitHubSearchKindSchema = ForgeSearchKindSchema;

export const ForgeSearchRequestSchema = z.object({
  type: z.literal("forge.search.request"),
  cwd: z.string(),
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
  kinds: z.array(ForgeSearchKindSchema).optional(),
  // Which item states to search; open items only when absent. "all" also reaches merged and
  // closed items, for looking up one known issue or change request. A daemon that predates the
  // field ignores it and searches open items.
  state: z.enum(["open", "all"]).optional(),
  requestId: z.string(),
});

// COMPAT(githubSearchRpc): legacy RPC retained when forge.search.* shipped in
// v0.2.0-beta.1. Stop serving and consuming it after 2027-01-17 once client
// and daemon floors are >= v0.2.0.
export const GitHubSearchRequestSchema = z.object({
  type: z.literal("github.search.request"),
  cwd: z.string(),
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
  kinds: z.array(GitHubSearchKindSchema).optional(),
  requestId: z.string(),
});

export const DirectorySuggestionsRequestSchema = z.object({
  type: z.literal("directory.suggestions.request"),
  query: z.string(),
  cwd: z.string().optional(),
  includeFiles: z.boolean().optional(),
  includeDirectories: z.boolean().optional(),
  matchMode: z.enum(["fuzzy", "suffix"]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  requestId: z.string(),
});

export const PaseoWorktreeListRequestSchema = z.object({
  type: z.literal("workspace.worktree.list.request"),
  cwd: z.string().optional(),
  repoRoot: z.string().optional(),
  requestId: z.string(),
});

export const PaseoWorktreeArchiveRequestSchema = z.object({
  type: z.literal("workspace.worktree.archive.request"),
  worktreePath: z.string().optional(),
  repoRoot: z.string().optional(),
  branchName: z.string().optional(),
  // COMPAT(worktreeArchiveWorkspaceId): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
  // Explicit workspace record to archive. A directory can back multiple workspaces
  // (Model B), so resolving the target by cwd alone picks the wrong record. When
  // present the daemon archives this exact workspace; when absent it falls back to
  // resolving by worktreePath, preferring the worktree-kind record on a cwd tie.
  workspaceId: z.string().optional(),
  // COMPAT(worktreeArchiveScope): added in v0.1.97, drop the gate when floor >= v0.1.97.
  // Scope of the archive operation. "workspace" archives a single workspace record
  // (today's default UI behavior). "worktree" archives every active workspace whose
  // cwd resolves to the target directory, then removes the directory if it is
  // Paseo-owned. Omitted/unknown values default to "workspace" for old-client safety.
  scope: z.enum(["workspace", "worktree"]).optional().default("workspace"),
  // COMPAT(worktreeDiskDeletion): added in v0.1.97, ignored as of v0.1.97
  // (disk removal derived from scope + last-reference + ownership); field
  // retained for wire parse-compat, drop when floor >= v0.1.97.
  deleteWorktreeFromDisk: z.boolean().optional().default(false),
  requestId: z.string(),
});

export const FirstAgentContextSchema = z.object({
  prompt: z.string().optional(),
  attachments: AgentAttachmentsSchema,
});

export const CreatePaseoWorktreeRequestSchema = z.object({
  type: z.literal("workspace.worktree.create.request"),
  cwd: z.string(),
  projectId: z.string().optional(),
  worktreeSlug: z.string().optional(),
  nameContext: z.string().optional(),
  attachments: AgentAttachmentsSchema.optional(),
  firstAgentContext: FirstAgentContextSchema.optional(),
  refName: z.string().min(1).optional(),
  action: z.enum(["branch-off", "checkout"]).optional(),
  checkoutSource: ChangeRequestCheckoutSourceSchema.optional(),
  // COMPAT(githubPrNumber): legacy GitHub checkout input retained when
  // checkoutSource shipped in v0.2.0-beta.1. Remove after 2027-01-17 once the
  // supported client floor is >= v0.2.0.
  githubPrNumber: z.number().int().positive().optional(),
  requestId: z.string(),
});

export const WorkspaceSetupStatusRequestSchema = z.object({
  type: z.literal("workspace.setup.status.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const WorkspaceSetupSubscribeRequestSchema = z.object({
  type: z.literal("workspace.setup.subscribe.request"),
  requestId: z.string(),
  workspaceId: z.string(),
});
export const WorkspaceSetupSummaryRequestSchema = z.object({
  type: z.literal("workspace.setup.summary.request"),
  requestId: z.string(),
  workspaceId: z.string(),
});

export const WorkspaceSetupRunRequestSchema = z.object({
  type: z.literal("workspace.setup.run.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

// COMPAT(desktopEditorBridge): added in v0.1.88, remove after 2026-12-03 once old clients no longer call daemon editor RPCs.
export const LegacyListAvailableEditorsRequestSchema = z.object({
  type: z.literal("editor.available.list.request"),
  requestId: z.string(),
});

export const LegacyOpenInEditorRequestSchema = z.object({
  type: z.literal("editor.open.request"),
  path: z.string(),
  editorId: z.string().trim().min(1),
  mode: z.enum(["open", "reveal"]).optional(),
  cwd: z.string().optional(),
  requestId: z.string(),
});

export const OpenProjectRequestSchema = z.object({
  type: z.literal("workspace.open.request"),
  // Path used only for workspace lookup/creation. Use the returned workspace.id for all subsequent references.
  cwd: z.string(),
  requestId: z.string(),
});

// Smallest shorthand repo path is "a/b": owner, slash, repository.
const MIN_REPOSITORY_PATH_LENGTH = 3;

export const ProjectAddRequestSchema = z.object({
  type: z.literal("project.add.request"),
  cwd: z.string(),
  requestId: z.string(),
});

export const ProjectCreateDirectoryRequestSchema = z.object({
  type: z.literal("project.create_directory.request"),
  parentPath: z.string(),
  name: z.string(),
  requestId: z.string(),
});

export const GithubRepositorySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  nameWithOwner: z.string().min(MIN_REPOSITORY_PATH_LENGTH),
  description: z.string().nullable(),
  visibility: z.enum(["public", "private", "internal"]),
  updatedAt: z.string(),
  cloneUrl: z.string().min(MIN_REPOSITORY_PATH_LENGTH),
});

export const WorkspaceGithubSearchRepositoriesRequestSchema = z.object({
  type: z.literal("workspace.github.search_repositories.request"),
  query: z.string(),
  limit: z.number().int().min(1).max(50).optional(),
  requestId: z.string(),
});

export const ProjectGithubCloneProtocolSchema = z.enum(["https", "ssh"]);

export const ProjectGithubCloneRequestSchema = z.object({
  type: z.literal("project.github.clone.request"),
  repo: z.string().trim().min(MIN_REPOSITORY_PATH_LENGTH),
  cloneProtocol: ProjectGithubCloneProtocolSchema.optional(),
  targetDirectory: z.string().trim().min(1),
  progress: z.boolean().optional(),
  requestId: z.string(),
});

export const ArchiveWorkspaceRequestSchema = z.object({
  type: z.literal("workspace.archive.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

// OS-enforced Agent write confinement layered on a Paseo-owned worktree (ADR-215).
// `worktree_writes` limits every Agent process tree to the worktree, its Git
// metadata, provider state and temporary directories.
export const WorkspaceSandboxSchema = z.enum(["worktree_writes"]);

// OS-enforced read-only confinement layered on an existing local directory.
// `read_only` runs every Agent process tree with the project directory and the
// rest of the user's files read-only. Kept apart from WorkspaceSandboxSchema,
// which shipped clients parse as a closed enum.
export const WorkspaceDirectorySandboxSchema = z.enum(["read_only"]);

// Create a new workspace record. Unlike open_project, this never deduplicates by
// directory: it always produces a fresh workspace. The source discriminates
// between an existing local directory, a newly created paseo worktree, and a
// super workspace holding one new worktree per selected project.
export const WorkspaceCreateRequestSchema = z.object({
  type: z.literal("workspace.create.request"),
  workspaceId: z
    .string()
    .regex(/^wks_[a-f0-9]{16}$/)
    .optional(),
  agent: WorkspaceInitialAgentSchema.optional(),
  subscribe: z.boolean().optional(),
  requestId: z.string(),
  idempotencyKey: z.string().min(1).max(512).optional(),
  // Optional user-set title applied to the created workspace.
  title: z.string().optional(),
  // Optional prompt context for workspace-level name/branch generation.
  firstAgentContext: FirstAgentContextSchema.optional(),
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("directory"),
      // Path of the existing checkout/directory to back the workspace.
      path: z.string(),
      projectId: z.string().optional(),
      // Send only when the host advertises `workspaceReadOnly`; older daemons
      // ignore the field and would create an unconfined local workspace.
      sandbox: WorkspaceDirectorySandboxSchema.optional(),
    }),
    z.object({
      kind: z.literal("worktree"),
      // The project whose repo the worktree is cut from.
      cwd: z.string().optional(),
      projectId: z.string().optional(),
      action: z.enum(["branch-off", "checkout"]).optional(),
      // Target branch for checkout, or base ref for branch-off.
      refName: z.string().min(1).optional(),
      baseBranch: z.string().optional(),
      // New branch name for branch-off. The worktree path may use a different slug.
      branchName: z.string().min(1).optional(),
      checkoutSource: ChangeRequestCheckoutSourceSchema.optional(),
      // COMPAT(githubPrNumber): legacy GitHub checkout input retained when
      // checkoutSource shipped in v0.2.0-beta.1. Remove after 2027-01-17 once
      // the supported client floor is >= v0.2.0.
      linkedWork: LinkedWorkSchema.optional(),
      githubPrNumber: z.number().int().positive().optional(),
      worktreeSlug: z.string().optional(),
      // Send only when the host advertises `workspaceSandbox`; older daemons
      // ignore the field and would create an unconfined worktree.
      sandbox: WorkspaceSandboxSchema.optional(),
    }),
    SuperWorkspaceSourceSchema,
  ]),
});

export const WorkspaceClearAttentionRequestSchema = z.object({
  type: z.literal("workspace.clear_attention.request"),
  workspaceId: z.union([z.string(), z.array(z.string())]),
  requestId: z.string(),
});

export const WorkspaceMarkUnreadRequestSchema = z.object({
  type: z.literal("workspace.mark_unread.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

// Highlighted diff token schema
// Note: style can be a compound class name (e.g., "heading meta") from the syntax highlighter
const HighlightTokenSchema = z.object({
  text: z.string(),
  style: z.string().nullable(),
});

const DiffLineSchema = z.object({
  type: z.enum(["add", "remove", "context", "header"]),
  content: z.string(),
  tokens: z.array(HighlightTokenSchema).optional(),
});

const DiffHunkSchema = z.object({
  oldStart: z.number(),
  oldCount: z.number(),
  newStart: z.number(),
  newCount: z.number(),
  lines: z.array(DiffLineSchema),
});

const ParsedDiffFileSchema = z.object({
  path: z.string(),
  // COMPAT(diffOldPath): added in v0.3.0, remove gate after 2027-02-09.
  oldPath: z.string().optional(),
  isNew: z.boolean(),
  isDeleted: z.boolean(),
  additions: z.number(),
  deletions: z.number(),
  hunks: z.array(DiffHunkSchema),
  status: z.enum(["ok", "too_large", "binary"]).optional(),
});

const FileExplorerEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["file", "directory"]),
  size: z.number(),
  modifiedAt: z.string(),
});

const FileExplorerFileSchema = z.object({
  path: z.string(),
  kind: z.enum(["text", "image", "binary"]),
  encoding: z.enum(["utf-8", "base64", "none"]),
  content: z.string().optional(),
  mimeType: z.string().optional(),
  size: z.number(),
  modifiedAt: z.string(),
  revision: z.string().optional(),
});

const FileExplorerDirectorySchema = z.object({
  path: z.string(),
  entries: z.array(FileExplorerEntrySchema),
});

export const FileExplorerRequestSchema = z.object({
  type: z.literal("fs.explorer.request"),
  cwd: z.string(),
  path: z.string().optional(),
  mode: z.enum(["list", "file"]),
  requestId: z.string(),
  acceptBinary: z.boolean().optional(),
  maxBytes: z.number().int().positive().optional(),
});

export const FileVersionSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    cwd: z.string(),
    path: z.string(),
    size: z.number().int().nonnegative(),
    modifiedAt: z.string(),
    revision: z.string().optional(),
  }),
  z.object({
    status: z.literal("missing"),
    cwd: z.string(),
    path: z.string(),
  }),
  z.object({
    status: z.literal("error"),
    cwd: z.string(),
    path: z.string(),
    error: z.string(),
  }),
]);

export const FileSubscribeRequestSchema = z.object({
  type: z.literal("fs.file.subscribe.request"),
  cwd: z.string(),
  path: z.string(),
  subscriptionId: z.string().optional(),
  requestId: z.string(),
});

export const FileUnsubscribeRequestSchema = z.object({
  type: z.literal("fs.file.unsubscribe.request"),
  subscriptionId: z.string(),
  requestId: z.string(),
});

export const FileWriteRequestSchema = z.object({
  type: z.literal("fs.file.write.request"),
  cwd: z.string(),
  path: z.string(),
  content: z.string(),
  expectedModifiedAt: z.string(),
  expectedRevision: z.string().optional(),
  requestId: z.string(),
});

export const FileEntryCreateRequestSchema = z.object({
  type: z.literal("fs.entry.create.request"),
  cwd: z.string(),
  parentPath: z.string(),
  name: z.string(),
  kind: z.enum(["file", "directory"]),
  requestId: z.string(),
});

export const FileEntryRenameRequestSchema = z.object({
  type: z.literal("fs.entry.rename.request"),
  cwd: z.string(),
  path: z.string(),
  name: z.string(),
  requestId: z.string(),
});

export const FileEntryDuplicateRequestSchema = z.object({
  type: z.literal("fs.entry.duplicate.request"),
  cwd: z.string(),
  path: z.string(),
  requestId: z.string(),
});

export const FileEntryDeleteRequestSchema = z.object({
  type: z.literal("fs.entry.delete.request"),
  cwd: z.string(),
  path: z.string(),
  requestId: z.string(),
});

export const ProjectIconGetRequestSchema = z.object({
  type: z.literal("project.icon.get.request"),
  projectId: z.string(),
  requestId: z.string(),
});

export const FileDownloadTokenRequestSchema = z.object({
  type: z.literal("fs.file.download_token.request"),
  cwd: z.string(),
  path: z.string(),
  requestId: z.string(),
});

export const FileUploadRequestSchema = z.object({
  type: z.literal("file.upload.request"),
  fileName: z.string().min(1),
  mimeType: z.string().min(1),
  size: z.number().int().nonnegative(),
  modifiedAt: z.string(),
  requestId: z.string(),
});

export const ClearAgentAttentionMessageSchema = z.object({
  type: z.literal("agent.attention.clear.request"),
  agentId: z.union([z.string(), z.array(z.string())]),
  requestId: z.string().optional(),
});

export const ClientHeartbeatMessageSchema = z.object({
  type: z.literal("session.heartbeat"),
  deviceType: z.enum(["web", "mobile"]),
  focusedAgentId: z.string().nullable(),
  // COMPAT(terminalFocusHeartbeat): added in v0.1.97, remove optional default after 2026-12-13 once old clients no longer send heartbeats without terminal focus.
  focusedTerminalId: z.string().nullable().optional().default(null),
  lastActivityAt: z.string(),
  appVisible: z.boolean(),
  appVisibilityChangedAt: z.string().optional(),
});

export const PingMessageSchema = z.object({
  type: z.literal("connection.ping"),
  requestId: z.string(),
  clientSentAt: z.number().int().optional(),
});

const ListCommandsDraftConfigSchema = z.object({
  provider: AgentProviderSchema,
  cwd: z.string(),
  modeId: z.string().optional(),
  model: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  featureValues: z.record(z.string(), z.unknown()).optional(),
});

export const ListProviderFeaturesRequestMessageSchema = z.object({
  type: z.literal("provider.features.list.request"),
  draftConfig: ListCommandsDraftConfigSchema,
  requestId: z.string(),
});

export const ListCommandsRequestSchema = z.object({
  type: z.literal("agent.commands.list.request"),
  agentId: z.string(),
  draftConfig: ListCommandsDraftConfigSchema.optional(),
  requestId: z.string(),
});

export const ListCommandsV2RequestSchema = ListCommandsRequestSchema.extend({
  type: z.literal("agent.commands.list.v2.request"),
});

export const RegisterPushTokenMessageSchema = z.object({
  type: z.literal("push.register"),
  token: z.string(),
});

export const PushUnregisterRequestSchema = z.object({
  type: z.literal("push.unregister.request"),
  token: z.string(),
  requestId: z.string(),
});

export const PushUnregisterResponseSchema = z.object({
  type: z.literal("push.unregister.response"),
  payload: z.object({
    requestId: z.string(),
  }),
});

// ============================================================================
// Terminal Messages
// ============================================================================

export const ListTerminalsRequestSchema = z.object({
  type: z.literal("terminal.list.request"),
  cwd: z.string().optional(),
  workspaceId: z.string().optional(),
  requestId: z.string(),
});

export const SubscribeTerminalsRequestSchema = z.object({
  type: z.literal("terminal.list.subscribe.request"),
  requestId: z.string().optional(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
});

export const UnsubscribeTerminalsRequestSchema = z.object({
  type: z.literal("terminal.list.unsubscribe.request"),
  cwd: z.string(),
  workspaceId: z.string().optional(),
});

export const CreateTerminalRequestSchema = z.object({
  type: z.literal("terminal.create.request"),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  name: z.string().optional(),
  agentId: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  // Initial PTY size. Added in v0.1.107; the app no longer sends it (the estimate cache that fed
  // it was removed — the pane-focus resize claim sizes the PTY instead). Kept and honored
  // permanently: released v0.1.107 clients still send it, and programmatic callers may pass an
  // exact size. Daemons without it start at 80x24 and the first resize corrects that.
  size: z
    .object({
      rows: z.number().int().positive(),
      cols: z.number().int().positive(),
    })
    .optional(),
  requestId: z.string(),
});

export const RenameTerminalRequestSchema = z.object({
  type: z.literal("terminal.rename.request"),
  terminalId: z.string(),
  title: z.string(),
  requestId: z.string(),
});

export const WorkspaceScriptListRequestSchema = z.object({
  type: z.literal("workspace.script.list.request"),
  workspaceId: z.string(),
  requestId: z.string(),
});

export const WorkspaceScriptStartRequestSchema = z.object({
  type: z.literal("workspace.script.start.request"),
  workspaceId: z.string(),
  scriptName: z.string(),
  requestId: z.string(),
});

export const WorkspaceScriptStopRequestSchema = z.object({
  type: z.literal("workspace.script.stop.request"),
  workspaceId: z.string(),
  scriptName: z.string(),
  requestId: z.string(),
});

export const SubscribeTerminalRequestSchema = z.object({
  type: z.literal("terminal.subscribe.request"),
  terminalId: z.string(),
  requestId: z.string(),
  restore: z
    .object({
      mode: z.enum(["live", "visible-snapshot", "full-snapshot"]),
      scrollbackLines: z.number().int().nonnegative().optional(),
      size: z
        .object({
          rows: z.number().int().positive(),
          cols: z.number().int().positive(),
        })
        .optional(),
    })
    .optional(),
});

export const UnsubscribeTerminalRequestSchema = z.object({
  type: z.literal("terminal.unsubscribe.request"),
  terminalId: z.string(),
});

const TerminalClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string() }),
  z.object({
    type: z.literal("resize"),
    rows: z.number(),
    cols: z.number(),
    intent: z.enum(["claim", "update"]).optional(),
  }),
  z.object({
    type: z.literal("mouse"),
    row: z.number(),
    col: z.number(),
    button: z.number(),
    action: z.enum(["down", "up", "move"]),
  }),
]);

export const TerminalInputSchema = z.object({
  type: z.literal("terminal.input"),
  terminalId: z.string(),
  message: TerminalClientMessageSchema,
});

export const KillTerminalRequestSchema = z.object({
  type: z.literal("terminal.kill.request"),
  terminalId: z.string(),
  requestId: z.string(),
});

export const CaptureTerminalRequestSchema = z.object({
  type: z.literal("terminal.capture.request"),
  terminalId: z.string(),
  start: z.number().int().optional(),
  end: z.number().int().optional(),
  stripAnsi: z.boolean().default(true),
  requestId: z.string(),
});

// These connection event streams have no directory bootstrap or timeline membership.
export const SessionEventSubscriptionSchema = z.enum([
  "project.update",
  "provider.snapshot.update",
  "agent.attention.required",
  "agent.permission.request",
  "agent.permission.resolved",
  "checkout.status.update",
  "script_status_update",
  "workspace.setup.progress",
  "workspace_setup_status",
  "agent.provider_subagents.update",
  "terminal.attention.required",
  "status.server_info",
  "status.daemon_config_changed",
  "activity.log",
]);
export type SessionEventSubscription = z.infer<typeof SessionEventSubscriptionSchema>;
export const SessionEventsSetSubscriptionRequestSchema = z.object({
  type: z.literal("session.events.set_subscription.request"),
  requestId: z.string(),
  events: z.array(SessionEventSubscriptionSchema),
  notifications: z.boolean().optional(),
});
export const SessionEventsSetSubscriptionResponseSchema = z.object({
  type: z.literal("session.events.set_subscription.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().optional(),
  }),
});

export const BrowserHostRegisterRequestSchema = z.object({
  type: z.literal("browser.host.register.request"),
  requestId: z.string(),
  hostKind: z.string().min(1),
  workspaceScoped: z.boolean().optional(),
  supportedCommands: z.array(z.enum(BROWSER_AUTOMATION_COMMAND_NAMES)).min(1),
});
export const BrowserHostRegisterResponseSchema = z.object({
  type: z.literal("browser.host.register.response"),
  payload: z.object({ requestId: z.string(), subscriptionId: z.string() }),
});

export const SubscriptionReleaseRequestSchema = z.object({
  type: z.literal("subscription.release.request"),
  requestId: z.string(),
  subscriptionId: z.string(),
});
export const SubscriptionReleaseResponseSchema = z.object({
  type: z.literal("subscription.release.response"),
  payload: z.object({ requestId: z.string(), subscriptionId: z.string() }),
});

export const SessionInboundMessageSchema = z.discriminatedUnion("type", [
  BrowserHostRegisterRequestSchema,
  SubscriptionReleaseRequestSchema,
  SessionEventsSetSubscriptionRequestSchema,
  BrowserAutomationExecuteResponseSchema,
  VoiceAudioChunkMessageSchema,
  AbortRequestMessageSchema,
  AudioPlayedMessageSchema,
  FetchAgentsRequestMessageSchema,
  FetchAgentHistoryRequestMessageSchema,
  FetchRecentProviderSessionsRequestMessageSchema,
  FetchProviderSessionPreviewRequestMessageSchema,
  FetchWorkspacesRequestMessageSchema,
  WorkspaceGetRequestMessageSchema,
  ProjectListRequestMessageSchema,
  TaskSubmitRequestSchema,
  TaskListRequestSchema,
  RulesListRequestSchema,
  RulesSetRequestSchema,
  ShareListRequestSchema,
  ShareGroupsListRequestSchema,
  ShareSetRequestSchema,
  ShareRemoveRequestSchema,
  FetchAgentRequestMessageSchema,
  AgentTimelineExportRequestMessageSchema,
  AgentTimelineExportCancelRequestMessageSchema,
  DeleteAgentRequestMessageSchema,
  ArchiveAgentRequestMessageSchema,
  CloseItemsRequestMessageSchema,
  UpdateAgentRequestMessageSchema,
  ProjectRenameRequestSchema,
  ProjectIconSetRequestSchema,
  ProjectRemoveRequestSchema,
  WorkspaceTitleSetRequestSchema,
  WorkspacePinSetRequestSchema,
  WorkspaceLabelListRequestSchema,
  WorkspaceLabelAssignmentSetRequestSchema,
  WorkspaceLabelUpdateRequestSchema,
  WorkspaceLabelDeleteRequestSchema,
  WorkspaceLabelDeleteInspectRequestSchema,
  WorkspaceRecoveryInspectRequestSchema,
  WorkspaceRecoveryRestoreRequestSchema,
  SetVoiceModeMessageSchema,
  SendAgentMessageRequestSchema,
  WaitForFinishRequestSchema,
  HostStatsRequestSchema,
  WorkspaceNotepadGetRequestSchema,
  WorkspaceNotepadWriteRequestSchema,
  WorkspaceStorageGetRequestSchema,
  WorkspaceStorageScanRequestSchema,
  DaemonGetStatusRequestSchema,
  RelayStatusRequestSchema,
  PublicationStatusRequestSchema,
  PublicationAuthorizeRequestSchema,
  PublicationStopRequestSchema,
  DaemonConfigReloadRequestSchema,
  DiagnosticsRequestSchema,
  AgentTimelineAppendRequestSchema,
  AgentSkillsGetStatusRequestSchema,
  AgentSkillsReconcileRequestSchema,
  AgentSkillsUninstallRequestSchema,
  AgentSkillsSaveSelectionRequestSchema,
  AgentSkillsImportLegacySelectionRequestSchema,
  GetDaemonConfigRequestMessageSchema,
  SetDaemonConfigRequestMessageSchema,
  ReadProjectConfigRequestMessageSchema,
  WriteProjectConfigRequestMessageSchema,
  DictationStreamStartMessageSchema,
  DictationStreamChunkMessageSchema,
  DictationStreamFinishMessageSchema,
  DictationStreamCancelMessageSchema,
  ListProviderModelsRequestMessageSchema,
  ListProviderModesRequestMessageSchema,
  ListProviderFeaturesRequestMessageSchema,
  ListAvailableProvidersRequestMessageSchema,
  GetProvidersSnapshotRequestMessageSchema,
  RefreshProvidersSnapshotRequestMessageSchema,
  ProviderConnectionRequestMessageSchema,
  ProviderDiagnosticRequestMessageSchema,
  ProviderPresetsDescribeRequestMessageSchema,
  ProviderPresetsListRequestMessageSchema,
  ProviderPresetsSaveRequestMessageSchema,
  ProviderPresetsDeleteRequestMessageSchema,
  ProviderUsageListRequestMessageSchema,
  ProviderUsageGetRequestMessageSchema,
  AgentStatisticsRequestMessageSchema,
  ProviderUsageLedgerRequestMessageSchema,
  ResumeAgentRequestMessageSchema,
  ImportAgentRequestMessageSchema,
  RefreshAgentRequestMessageSchema,
  CancelAgentRequestMessageSchema,
  UpdateAgentQueueRequestMessageSchema,
  ShutdownServerRequestMessageSchema,
  RestartServerRequestMessageSchema,
  DaemonUpdateRequestMessageSchema,
  FetchAgentTimelineRequestMessageSchema,
  AgentTimelineSearchRequestMessageSchema,
  AgentTimelineListPromptsRequestMessageSchema,
  SubagentListRequestMessageSchema,
  SubagentGuideRequestMessageSchema,
  SubagentStopRequestMessageSchema,
  ProviderSubagentListRequestMessageSchema,
  ProviderSubagentTimelineRequestMessageSchema,
  SetAgentTimelineSubscriptionRequestMessageSchema,
  AgentForkContextRequestMessageSchema,
  AgentContextCompactRequestMessageSchema,
  SetAgentModeRequestMessageSchema,
  SelectAgentModelPresetRequestSchema,
  AgentModelPresetContextRequestSchema,
  SetAgentModelRequestMessageSchema,
  SetAgentThinkingRequestMessageSchema,
  SetAgentFeatureRequestMessageSchema,
  AgentConfigApplyRequestMessageSchema,
  AgentDetachRequestMessageSchema,
  AgentRewindRequestMessageSchema,
  SideAskRequestSchema,
  SideCancelRequestSchema,
  SideHistoryRequestSchema,
  SideTransferRequestSchema,
  AgentPermissionResponseMessageSchema,
  CheckoutStatusRequestSchema,
  CheckoutDiffGetRequestSchema,
  SubscribeCheckoutDiffRequestSchema,
  UnsubscribeCheckoutDiffRequestSchema,
  CheckoutCommitRequestSchema,
  CheckoutMergeRequestSchema,
  CheckoutMergeFromBaseRequestSchema,
  CheckoutResetWorkspaceRequestSchema,
  CheckoutPullRequestSchema,
  CheckoutSetBaseRequestSchema,
  CheckoutRebaseRequestSchema,
  CheckoutPushRequestSchema,
  CheckoutRefreshRequestSchema,
  CheckoutDiscardChangesRequestSchema,
  CheckoutPrCreateRequestSchema,
  CheckoutPrMergeRequestSchema,
  CheckoutPrUpdateRequestSchema,
  CheckoutForgeSetAutoMergeRequestSchema,
  CheckoutGithubSetAutoMergeRequestSchema,
  CheckoutCommitsListRequestSchema,
  CheckoutCommitFileDiffRequestSchema,
  CheckoutForgeGetCheckDetailsRequestSchema,
  CheckoutGithubGetCheckDetailsRequestSchema,
  CheckoutPrStatusRequestSchema,
  CheckoutGithubBrowseRequestSchema,
  CheckoutGithubChangeRequestSchema,
  GithubAccountRequestSchema,
  WorkspacePrFollowSetRequestSchema,
  CheckoutPrDiffRequestSchema,
  CheckoutPrRerunRequestSchema,
  PullRequestTimelineRequestSchema,
  CheckoutSwitchBranchRequestSchema,
  CheckoutRenameBranchRequestSchema,
  StashSaveRequestSchema,
  StashPopRequestSchema,
  StashListRequestSchema,
  ValidateBranchRequestSchema,
  BranchSuggestionsRequestSchema,
  ForgeSearchRequestSchema,
  GitHubSearchRequestSchema,
  DirectorySuggestionsRequestSchema,
  PaseoWorktreeListRequestSchema,
  PaseoWorktreeArchiveRequestSchema,
  CreatePaseoWorktreeRequestSchema,
  WorkspaceSetupStatusRequestSchema,
  WorkspaceSetupSubscribeRequestSchema,
  WorkspaceSetupSummaryRequestSchema,
  WorkspaceSetupRunRequestSchema,
  LegacyListAvailableEditorsRequestSchema,
  LegacyOpenInEditorRequestSchema,
  OpenProjectRequestSchema,
  ProjectAddRequestSchema,
  ProjectCreateDirectoryRequestSchema,
  WorkspaceGithubSearchRepositoriesRequestSchema,
  ProjectGithubCloneRequestSchema,
  ArchiveWorkspaceRequestSchema,
  WorkspaceCreateRequestSchema,
  AgentCreateRequestSchema,
  CreationSubscribeRequestSchema,
  WorkspaceClearAttentionRequestSchema,
  WorkspaceMarkUnreadRequestSchema,
  FileExplorerRequestSchema,
  FileSubscribeRequestSchema,
  FileUnsubscribeRequestSchema,
  FileWriteRequestSchema,
  FileEntryCreateRequestSchema,
  FileEntryRenameRequestSchema,
  FileEntryDuplicateRequestSchema,
  FileEntryDeleteRequestSchema,
  ProjectIconGetRequestSchema,
  FileDownloadTokenRequestSchema,
  FileUploadRequestSchema,
  ClearAgentAttentionMessageSchema,
  ClientHeartbeatMessageSchema,
  PingMessageSchema,
  ListCommandsRequestSchema,
  ListCommandsV2RequestSchema,
  RegisterPushTokenMessageSchema,
  PushUnregisterRequestSchema,
  ListTerminalsRequestSchema,
  SubscribeTerminalsRequestSchema,
  UnsubscribeTerminalsRequestSchema,
  CreateTerminalRequestSchema,
  RenameTerminalRequestSchema,
  WorkspaceScriptListRequestSchema,
  WorkspaceScriptStartRequestSchema,
  WorkspaceScriptStopRequestSchema,
  SubscribeTerminalRequestSchema,
  UnsubscribeTerminalRequestSchema,
  TerminalInputSchema,
  KillTerminalRequestSchema,
  CaptureTerminalRequestSchema,
  ...BOT_REQUEST_SCHEMAS,
  ScheduleCreateRequestSchema,
  ScheduleListRequestSchema,
  ScheduleInspectRequestSchema,
  ScheduleLogsRequestSchema,
  SchedulePauseRequestSchema,
  ScheduleResumeRequestSchema,
  ScheduleDeleteRequestSchema,
  ScheduleRunOnceRequestSchema,
  ScheduleRunOnceStartRequestSchema,
  ScheduleUpdateRequestSchema,
]);

export type SessionInboundMessage = z.infer<typeof SessionInboundMessageSchema>;

// ============================================================================
// Session Outbound Messages (Session emits these)
// ============================================================================

export const ActivityLogPayloadSchema = z.object({
  subscriptionId: z.string().optional(),
  id: z.string(),
  timestamp: z.coerce.date(),
  type: z.enum(["transcript", "assistant", "tool_call", "tool_result", "error", "system"]),
  content: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const ActivityLogMessageSchema = z.object({
  type: z.literal("activity.log"),
  payload: ActivityLogPayloadSchema,
});

export const AssistantChunkMessageSchema = z.object({
  type: z.literal("voice.assistant.chunk"),
  payload: z.object({
    chunk: z.string(),
  }),
});

export const AudioOutputMessageSchema = z.object({
  type: z.literal("voice.audio.output"),
  payload: z.object({
    audio: z.string(), // base64 encoded
    format: z.string(),
    id: z.string(),
    isVoiceMode: z.boolean(), // Mode when audio was generated (for drift protection)
    groupId: z.string().optional(), // Logical utterance id
    chunkIndex: z.number().int().nonnegative().optional(),
    isLastChunk: z.boolean().optional(),
  }),
});

export const TranscriptionResultMessageSchema = z.object({
  type: z.literal("voice.transcription.result"),
  payload: z.object({
    text: z.string(),
    language: z.string().optional(),
    duration: z.number().optional(),
    requestId: z.string(), // Echoed back from request for tracking
    avgLogprob: z.number().optional(),
    isLowConfidence: z.boolean().optional(),
    byteLength: z.number().optional(),
    format: z.string().optional(),
    debugRecordingPath: z.string().optional(),
  }),
});

export const VoiceSessionClosedMessageSchema = z.object({
  type: z.literal("voice.session.closed"),
  payload: z.object({}),
});

export const VoiceErrorMessageSchema = z.object({
  type: z.literal("voice.error"),
  payload: z.object({
    error: z.string(),
    reasonCode: z.string(),
    retryable: z.boolean(),
  }),
});

export const VoiceInputStateMessageSchema = z.object({
  type: z.literal("voice.input.state"),
  payload: z.object({
    isSpeaking: z.boolean(),
  }),
});

export const DictationStreamAckMessageSchema = z.object({
  type: z.literal("dictation.stream.ack"),
  payload: z.object({
    dictationId: z.string(),
    ackSeq: z.number().int(),
  }),
});

export const DictationStreamFinishAcceptedMessageSchema = z.object({
  type: z.literal("dictation.stream.finish.accepted"),
  payload: z.object({
    dictationId: z.string(),
    timeoutMs: z.number().int().positive(),
  }),
});

export const DictationStreamPartialMessageSchema = z.object({
  type: z.literal("dictation.stream.partial"),
  payload: z.object({
    dictationId: z.string(),
    text: z.string(),
  }),
});

export const DictationStreamFinalMessageSchema = z.object({
  type: z.literal("dictation.stream.final"),
  payload: z.object({
    dictationId: z.string(),
    text: z.string(),
    debugRecordingPath: z.string().optional(),
  }),
});

export const DictationStreamErrorMessageSchema = z.object({
  type: z.literal("dictation.stream.error"),
  payload: z.object({
    dictationId: z.string(),
    error: z.string(),
    retryable: z.boolean(),
    reasonCode: z.string().optional(),
    missingModelIds: z.array(z.string()).optional(),
    debugRecordingPath: z.string().optional(),
  }),
});

export const ServerCapabilityStateSchema = z.object({
  enabled: z.boolean(),
  reason: z.string(),
});

export const ServerVoiceCapabilitiesSchema = z.object({
  dictation: ServerCapabilityStateSchema,
  voice: ServerCapabilityStateSchema,
});

export const ServerCapabilitiesSchema = z
  .object({
    voice: ServerVoiceCapabilitiesSchema.optional(),
  })
  .passthrough();

const ServerInfoHostnameSchema = z.unknown().transform((value): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
});

const ServerInfoVersionSchema = z.unknown().transform((value): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
});

const ServerCapabilitiesFromUnknownSchema = z
  .unknown()
  .optional()
  .transform((value): z.infer<typeof ServerCapabilitiesSchema> | undefined => {
    if (value === undefined) {
      return undefined;
    }
    const parsed = ServerCapabilitiesSchema.safeParse(value);
    if (!parsed.success) {
      return undefined;
    }
    return parsed.data;
  });

export const ServerInfoStatusPayloadSchema = z
  .object({
    status: z.literal("server_info"),
    // Only guest handshakes carry a Host grant.
    sharePermission: SharePermissionSchema.optional(),
    // Effective methods for this guest connection, after Host policy evaluation.
    shareCapabilities: z
      .object({
        listAgents: z.boolean(),
        sendMessage: z.boolean(),
        submitTask: z.boolean(),
        terminalInput: z.boolean(),
      })
      .optional(),
    serverId: z.string().trim().min(1),
    hostname: ServerInfoHostnameSchema.optional(),
    version: ServerInfoVersionSchema.optional(),
    // COMPAT(sessionPermissions): optional while clients support older daemons.
    permissions: z.array(DaemonPermissionSchema).optional(),
    // COMPAT(desktopManaged): added in v0.1.X, remove optional parsing after 2027-01-16.
    desktopManaged: z.boolean().optional(),
    capabilities: ServerCapabilitiesFromUnknownSchema.optional(),
    // Hosts may expose only a subset of the legacy session event producers.
    sessionEventTypes: z.array(z.string()).optional(),
    // COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
    features: z
      .object({
        // COMPAT(agentRequestReceipts): added in v0.8.0; remove gate after 2027-03-05.
        agentRequestReceipts: z.boolean().optional(),
        // COMPAT(workspaceRequestReceipts): added in v0.8.0; remove gate after 2027-03-07.
        workspaceRequestReceipts: z.boolean().optional(),
        creationLifecycle: z.boolean().optional(),
        agentTimelineExport: z.boolean().optional(),
        workspaceBots: z.boolean().optional(),
        workspaceBotChatReception: z.boolean().optional(),
        workspaceBotSharedContext: z.boolean().optional(),
        workspaceBotPermissions: z.boolean().optional(),
        workspaceBotNotifications: z.boolean().optional(),
        workspaceBotTickets: z.boolean().optional(),
        workspaceBotTicketAnswers: z.boolean().optional(),
        workspaceNotepad: z.boolean().optional(),
        workspaceStorage: z.boolean().optional(),
        workspaceBotFeishuSetup: z.boolean().optional(),
        workspaceBotLarkSetup: z.boolean().optional(),
        workspaceBotTelegramSetup: z.boolean().optional(),
        workspaceBotWeixinSetup: z.boolean().optional(),
        workspaceBotQqSetup: z.boolean().optional(),
        workspaceBotImessageSetup: z.boolean().optional(),
        workspaceBotWebhookSetup: z.boolean().optional(),
        workspaceBotGithubSetup: z.boolean().optional(),
        workspaceBotGithubCredentialSetup: z.boolean().optional(),
        workspaceBotGithubSlugDiscovery: z.boolean().optional(),
        // COMPAT(botPermissionGroups): added in v0.3.16, remove gate after 2027-06-30.
        workspaceBotPermissionGroups: z.boolean().optional(),
        // COMPAT(botManageScope): added in v0.3.18, remove gate after 2027-06-30.
        workspaceBotManageScope: z.boolean().optional(),
        workspaceBotAgentConfigs: z.boolean().optional(),
        // COMPAT(botChannelAccess): added in v0.3.18, remove gate after 2027-06-30.
        workspaceBotChannelAccess: z.boolean().optional(),
        // COMPAT(botImages): added in v0.3.26, remove gate after 2027-06-30.
        workspaceBotImages: z.boolean().optional(),
        providersSnapshot: z.boolean().optional(),
        // COMPAT(providersSnapshotCwd): added in v0.3.2, remove gate after 2027-02-10.
        providersSnapshotCwd: z.boolean().optional(),
        // COMPAT(directorySync): added in v0.3.x, remove gate after 2027-02-12.
        directorySync: z.boolean().optional(),
        // False when directories are fetched as snapshots instead of live subscriptions.
        directorySubscriptions: z.boolean().optional(),
        // False when the host has no pairing transport installed.
        daemonPairing: z.boolean().optional(),
        // False when providers are managed by their native CLIs, not daemon overrides.
        providerConfiguration: z.boolean().optional(),
        // Host-managed model endpoints have their own RPC, independent of the CLI editor.
        providerConnections: z.boolean().optional(),
        // COMPAT(workspaceLabels): added in v0.5.0, remove after 2027-08-14.
        workspaceLabels: z.boolean().optional(),
        // COMPAT(workspaceSetupRun): added in v0.8.0, remove gate after 2027-09-02.
        workspaceSetupRun: z.boolean().optional(),
        workspaceSetupObservation: z.boolean().optional(),
        // COMPAT(workspaceTerminals): added in v0.8.0, remove gate after 2027-09-05.
        workspaceTerminals: z.boolean().optional(),
        // COMPAT(checkoutForgeSetAutoMerge): added in v0.2.0-beta.1. Remove the
        // feature gate and checkoutGithubSetAutoMerge fallback after 2027-01-17
        // once the supported daemon floor is >= v0.2.0.
        checkoutForgeSetAutoMerge: z.boolean().optional(),
        // COMPAT(checkoutRebase): added in v0.2.26, remove gate after 2027-05-24.
        checkoutRebase: z.boolean().optional(),
        checkoutPrUpdate: z.boolean().optional(),
        checkoutGithubBrowse: z.boolean().optional(),
        checkoutGithubChange: z.boolean().optional(),
        githubCache: z.boolean().optional(),
        githubEditDeltas: z.boolean().optional(),
        githubCheckParts: z.boolean().optional(),
        githubEvents: z.boolean().optional(),
        githubChoices: z.boolean().optional(),
        githubCommits: z.boolean().optional(),
        githubMerge: z.boolean().optional(),
        githubAccount: z.boolean().optional(),
        workspacePrFollowSet: z.boolean().optional(),
        checkoutPrDiff: z.boolean().optional(),
        checkoutPrRerun: z.boolean().optional(),
        // COMPAT(checkoutSetBase): added in v0.3.3, remove gate after 2027-06-01.
        checkoutSetBase: z.boolean().optional(),
        // COMPAT(checkoutGithubSetAutoMerge): added in v0.1.75 and retained as
        // the fallback for checkoutForgeSetAutoMerge. Stop advertising and
        // consuming it after 2027-01-17 once supported floors are >= v0.2.0.
        checkoutGithubSetAutoMerge: z.boolean().optional(),
        // COMPAT(githubCheckDetails): added in v0.1.92 and retained as the
        // fallback for forgeCheckDetails. Stop advertising and consuming it
        // after 2027-01-17 once supported floors are >= v0.2.0.
        githubCheckDetails: z.boolean().optional(),
        // COMPAT(forgeCheckDetails): added in v0.2.0-beta.1. Remove the feature
        // gate and githubCheckDetails fallback after 2027-01-17 once the
        // supported daemon floor is >= v0.2.0.
        forgeCheckDetails: z.boolean().optional(),
        // COMPAT(forgeSearch): added in v0.2.0-beta.1. Remove the feature gate
        // and github_search fallback after 2027-01-17 once the supported daemon
        // floor is >= v0.2.0.
        forgeSearch: z.boolean().optional(),
        // COMPAT(daemonStatusRpc): added in v0.1.76, remove gate after 2026-11-18.
        daemonStatusRpc: z.boolean().optional(),
        hostStats: z.boolean().optional(),
        onlineServiceSync: z.boolean().optional(),
        // COMPAT(daemonConfigReload): added in v0.4.0, remove gate after 2027-02-14.
        daemonConfigReload: z.boolean().optional(),
        // COMPAT(relayConfig): added in v0.2.6, remove gate after 2027-01-31.
        relayConfig: z.boolean().optional(),
        // COMPAT(pushTokenRevocation): added in v0.3.2, remove gate after 2027-02-10.
        pushTokenRevocation: z.boolean().optional(),
        pluginTimelineItems: z.boolean().optional(),
        // COMPAT(skillManagement): added in v0.4.0, remove gate after 2027-08-16.
        skillManagement: z.boolean().optional(),
        // COMPAT(terminalRestoreModes): added in v0.1.81, remove gate after 2026-11-23.
        "terminal-restore-modes": z.boolean().optional(),
        // COMPAT(terminalInputModeReplay): added in v0.2.6, remove gate after 2027-02-02.
        "terminal-input-mode-replay": z.boolean().optional(),
        // COMPAT(terminalSizeOwnership): added in v0.2.6, remove gate after 2027-02-02.
        "terminal-size-ownership": z.boolean().optional(),
        // COMPAT(rewind): added in v0.1.X, drop the gate when floor >= v0.1.X.
        rewind: z.boolean().optional(),
        // COMPAT(agentTimelinePromptIndex): added in v0.2.X, drop the gate when floor >= v0.2.X.
        agentTimelinePromptIndex: z.boolean().optional(),
        // COMPAT(agentHistorySearch): added in v0.3.0, remove gate after 2027-02-07.
        agentHistorySearch: z.boolean().optional(),
        // COMPAT(checkoutRefresh): added in v0.1.86, remove gate after 2026-11-29.
        checkoutRefresh: z.boolean().optional(),
        // COMPAT(workspaceMultiplicity): added in v0.1.97, drop the gate when floor >= v0.1.97
        workspaceMultiplicity: z.boolean().optional(),
        workspaceTargetRead: z.boolean().optional(),
        // COMPAT(projectRemove): added in v0.1.97, drop the gate when floor >= v0.1.97.
        projectRemove: z.boolean().optional(),
        // COMPAT(projectAdd): added in v0.1.97, drop the gate when floor >= v0.1.97.
        projectAdd: z.boolean().optional(),
        // COMPAT(worktreeRestore): added in v0.1.97, drop the gate when floor >= v0.1.97
        worktreeRestore: z.boolean().optional(),
        // COMPAT(workspaceRecovery): added in v0.1.105, remove after 2027-01-11 once daemon floor >= v0.1.105.
        workspaceRecovery: z.boolean().optional(),
        // COMPAT(workspaceFileEditing): added in v0.2.0, remove after 2027-01-18 once daemon floor >= v0.2.0.
        workspaceFileEditing: z.boolean().optional(),
        // COMPAT(providerUsageList): added in v0.1.98, drop the gate when daemon floor >= v0.1.98.
        providerUsageList: z.boolean().optional(),
        // COMPAT(providerUsageLedger): added in v0.2.8, remove gate after 2027-02-11.
        providerUsageLedger: z.boolean().optional(),
        agentStatistics: z.boolean().optional(),
        // COMPAT(agentDetach): added in v0.1.98, remove gate after 2026-12-19 once daemon floor >= v0.1.98.
        agentDetach: z.boolean().optional(),
        // COMPAT(agentThinkingUpdate): added in v0.2.4, remove gate after 2027-01-28.
        agentThinkingUpdate: z.boolean().optional(),
        // COMPAT(daemonDiagnostics): added in v0.1.100, remove gate after 2026-12-25 once daemon floor >= v0.1.100.
        daemonDiagnostics: z.boolean().optional(),
        // COMPAT(daemonSelfUpdate): added in v0.1.93, remove gate after 2026-12-13.
        daemonSelfUpdate: z.boolean().optional(),
        // COMPAT(agentForkContext): added in v0.1.102, remove gate after 2026-12-28.
        agentForkContext: z.boolean().optional(),
        // COMPAT(agentForkContextCursor): added in v0.1.108, remove gate after 2027-01-14.
        agentForkContextCursor: z.boolean().optional(),
        // COMPAT(providerSubagents): added in v0.1.107, remove gate after 2027-01-12.
        unifiedSubagentAgents: z.boolean().optional(),
        providerSubagents: z.boolean().optional(),
        // COMPAT(projectedSubagentTimeline): added after v0.8.0, remove gates after 2027-03-14; retain wire field.
        projectedSubagentTimeline: z.boolean().optional(),
        // COMPAT(providerSubagentNesting): added in v0.7, remove gate after 2027-03-04.
        providerSubagentNesting: z.boolean().optional(),
        // COMPAT(subagentControls): introduced after v0.2.24; remove gate after 2027-05-23.
        subagentControls: z.boolean().optional(),
        // COMPAT(workspacePinning): added in v0.1.107, remove gate after 2027-01-12.
        workspacePinning: z.boolean().optional(),
        // COMPAT(workspaceMarkUnread): added in v0.5.0, remove after 2027-08-20.
        workspaceMarkUnread: z.boolean().optional(),
        // COMPAT(projectGithubClone): added in v0.1.108, remove gate after 2027-01-15.
        projectGithubClone: z.boolean().optional(),
        // COMPAT(workspaceGithubRepositorySearch): added in v0.1.108, remove gate after 2027-01-15.
        workspaceGithubRepositorySearch: z.boolean().optional(),
        // COMPAT(projectCreateDirectory): added in v0.1.108, remove gate after 2027-01-15.
        projectCreateDirectory: z.boolean().optional(),
        // COMPAT(projectList): added in v0.2.4, drop the gate when floor >= v0.2.4.
        projectList: z.boolean().optional(),
        // COMPAT(commitsList): added in v0.1.110, remove gate after 2027-01-16.
        commitsList: z.boolean().optional(),
        // COMPAT(commitBaseClassification): added in v0.2.0, remove gate after 2027-01-23.
        commitBaseClassification: z.boolean().optional(),
        // COMPAT(providerRemoval): added in v0.1.105, drop the gate when floor >= v0.1.105.
        providerRemoval: z.boolean().optional(),
        // COMPAT(importSessionWorkspaceTarget): added in v0.1.110, remove gate after 2027-01-16.
        importSessionWorkspaceTarget: z.boolean().optional(),
        // COMPAT(importSessionSearch): added in v0.8.0, remove gate after 2027-03-02.
        importSessionSearch: z.boolean().optional(),
        // COMPAT(importSessionPreview): added in v0.2.7; host-version gate for read-only
        // native session preview. Per-provider support comes from supportsSessionPreview.
        importSessionPreview: z.boolean().optional(),
        // COMPAT(forgeProviders): added in v0.2.0-beta.1. Drop the gate after
        // 2027-01-17 once the supported daemon floor is >= v0.2.0.
        // Daemon advertises pluggable non-GitHub forge support (the forge registry);
        // the client gates non-GitHub setup UI on it.
        forgeProviders: z.boolean().optional(),
        // Host can create sandboxed worktrees (macOS daemons from v0.2.1).
        workspaceSandbox: z.boolean().optional(),
        // Host can create read-only workspaces (`workspace-readonly-v1`).
        workspaceReadOnly: z.boolean().optional(),
        // Host can create super workspaces (`workspace-super-v1`).
        workspaceSuper: z.boolean().optional(),
        // COMPAT(selectiveAgentTimeline): added in v0.1.106, remove after 2027-01-12.
        selectiveAgentTimeline: z.boolean().optional(),
        agentTimelineCachedReads: z.boolean().optional(),
        explicitEventSubscriptions: z.boolean().optional(),
        ownedSubscriptions: z.boolean().optional(),
        // COMPAT(canonicalSubmittedPrompts): added in v0.2.6, remove gate after 2027-01-30.
        canonicalSubmittedPrompts: z.boolean().optional(),
        // COMPAT(agentTurnIdentity): accept peers that observed pre-release v0.2.6 through 2027-01-31.
        agentTurnIdentity: z.boolean().optional(),
        // COMPAT(stableProjectIdentity): added in v0.1.109, remove gate after 2027-01-15.
        stableProjectIdentity: z.boolean().optional(),
        // COMPAT(workspaceScriptManagement): added in v0.1.105, remove gate after 2027-01-10.
        workspaceScriptManagement: z.boolean().optional(),
        // COMPAT(projectCustomIcon): added in v0.2.0, remove after 2027-01-20.
        projectCustomIcon: z.boolean().optional(),
        // COMPAT(fsEntryOps): added in v0.3.0, remove gate after 2027-02-08.
        fsEntryOps: z.boolean().optional(),
        // COMPAT(fsEntryDuplicate): added in v0.3.0, remove gate after 2027-02-09.
        fsEntryDuplicate: z.boolean().optional(),
        // COMPAT(checkoutDiscardChanges): added in v0.3.0, remove gate after 2027-02-08.
        checkoutDiscardChanges: z.boolean().optional(),
        // COMPAT(checkoutDiffAll): added in v0.3.17, remove gate after 2027-03-14.
        // An older daemon rejects the "all" comparison and review attachments made in it.
        checkoutDiffAll: z.boolean().optional(),
        // COMPAT(agentProfiles): added in v0.3.2, remove gate after 2027-02-11.
        // An older daemon parses its persisted config strictly, so writing
        // agentProfiles to one is silently dropped. The client hides the feature
        // rather than letting a save appear to succeed.
        agentProfiles: z.boolean().optional(),
        // COMPAT(agentConfigApply): added in v0.3.2, remove gate after 2027-02-11.
        agentConfigApply: z.boolean().optional(),
        agentCommandOwnership: z.boolean().optional(),
        agentModelPresetSelection: z.boolean().optional(),
        // Preset management requires all four provider.presets RPCs on the host.
        providerPresets: z.boolean().optional(),
        // COMPAT(sideQuestions): added in v0.2.11, remove gate after 2027-11-11 once
        // the supported daemon floor advertises the typed BTW methods.
        sideQuestions: z.boolean().optional(),
        agentInputQueue: z.boolean().optional(),
        // COMPAT(scheduleRunStart): added in v0.3.27, remove gate after 2027-06-22.
        // An older daemon answers a manual schedule run only when the run ends.
        scheduleRunStart: z.boolean().optional(),
      })
      .optional(),
  })
  .passthrough()
  .transform((payload) => ({
    ...payload,
    hostname: payload.hostname ?? null,
    version: payload.version ?? null,
  }));

export const StatusMessageSchema = z.object({
  type: z.literal("status"),
  payload: z
    .object({
      status: z.string(),
    })
    .passthrough(), // Allow additional fields
});

export const PongMessageSchema = z.object({
  type: z.literal("connection.pong"),
  payload: z.object({
    requestId: z.string(),
    clientSentAt: z.number().int().optional(),
    serverReceivedAt: z.number().int(),
    serverSentAt: z.number().int(),
  }),
});

export const RpcErrorMessageSchema = z.object({
  type: z.literal("rpc_error"),
  payload: z.object({
    requestId: z.string(),
    requestType: z.string().optional(),
    error: z.string(),
    code: z.string().optional(),
  }),
});

const AgentStatusWithRequestSchema = z.object({
  agentId: z.string(),
  requestId: z.string(),
});

const AgentStatusWithTimelineSchema = AgentStatusWithRequestSchema.extend({
  timelineSize: z.number().optional(),
});

export const AgentCreatedStatusPayloadSchema = z
  .object({
    status: z.literal("agent_created"),
    agent: AgentSnapshotPayloadSchema,
  })
  .extend(AgentStatusWithRequestSchema.shape);

export const AgentCreateFailedStatusPayloadSchema = z.object({
  status: z.literal("agent_create_failed"),
  requestId: z.string(),
  error: z.string(),
  errorCode: z.string().optional(),
});

export const AgentResumedStatusPayloadSchema = z
  .object({
    status: z.literal("agent_resumed"),
    agent: AgentSnapshotPayloadSchema,
  })
  .extend(AgentStatusWithTimelineSchema.shape);

export const AgentRefreshedStatusPayloadSchema = z
  .object({
    status: z.literal("agent_refreshed"),
  })
  .extend(AgentStatusWithTimelineSchema.shape);

export const RestartRequestedStatusPayloadSchema = z.object({
  status: z.literal("restart_requested"),
  clientId: z.string(),
  reason: z.string().optional(),
  requestId: z.string(),
});

export const ShutdownRequestedStatusPayloadSchema = z.object({
  status: z.literal("shutdown_requested"),
  clientId: z.string(),
  requestId: z.string(),
});

export const DaemonConfigChangedStatusPayloadSchema = z
  .object({
    status: z.literal("daemon_config_changed"),
    config: MutableDaemonConfigSchema,
  })
  .passthrough();

export const KnownStatusPayloadSchema = z.discriminatedUnion("status", [
  AgentCreatedStatusPayloadSchema,
  AgentCreateFailedStatusPayloadSchema,
  AgentResumedStatusPayloadSchema,
  AgentRefreshedStatusPayloadSchema,
  ShutdownRequestedStatusPayloadSchema,
  RestartRequestedStatusPayloadSchema,
  DaemonConfigChangedStatusPayloadSchema,
]);

export const ArtifactMessageSchema = z.object({
  type: z.literal("artifact"),
  payload: z.object({
    type: z.enum(["markdown", "diff", "image", "code"]),
    id: z.string(),
    title: z.string(),
    content: z.string(),
    isBase64: z.boolean(),
  }),
});

export const ProjectCheckoutLiteNotGitPayloadSchema = z
  .object({
    cwd: z.string(),
    isGit: z.literal(false),
    currentBranch: z.null(),
    remoteUrl: z.null(),
    worktreeRoot: z.null().optional(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.null(),
  })
  .transform((value) => ({
    ...value,
    worktreeRoot: null,
  }));

export const ProjectCheckoutLiteGitNonPaseoPayloadSchema = z
  .object({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string().optional(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.string().nullable().optional().default(null),
  })
  .transform((value) => ({
    ...value,
    worktreeRoot: value.worktreeRoot ?? value.cwd,
  }));

export const ProjectCheckoutLiteGitPaseoPayloadSchema = z
  .object({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string().optional(),
    isPaseoOwnedWorktree: z.literal(true),
    mainRepoRoot: z.string(),
  })
  .transform((value) => ({
    ...value,
    worktreeRoot: value.worktreeRoot ?? value.cwd,
  }));

export const ProjectCheckoutLitePayloadSchema = z.union([
  ProjectCheckoutLiteNotGitPayloadSchema,
  ProjectCheckoutLiteGitNonPaseoPayloadSchema,
  ProjectCheckoutLiteGitPaseoPayloadSchema,
]);

export const ProjectPlacementPayloadSchema = z.object({
  projectKey: z.string(),
  projectName: z.string(),
  workspaceName: z.string().nullable().optional(),
  checkout: ProjectCheckoutLitePayloadSchema,
});

export const WorkspaceScriptLifecycleSchema = z.enum(["running", "stopped"]);
export const WorkspaceScriptHealthSchema = z.enum(["healthy", "unhealthy"]);

export const WorkspaceScriptPayloadSchema = z.object({
  scriptName: z.string(),
  runId: z.string().nullable().optional(),
  type: z.enum(["script", "service"]).optional().default("service"),
  hostname: z.string(),
  port: z.number().int().positive().nullable(),
  lifecycle: WorkspaceScriptLifecycleSchema,
  health: WorkspaceScriptHealthSchema.nullable(),
  exitCode: z.number().nullable().optional().default(null),
  terminalId: z.string().nullable().optional().default(null),
});

const WorkspaceGitRuntimePayloadSchema = z
  .object({
    currentBranch: z.string().nullable().optional(),
    remoteUrl: z.string().nullable().optional(),
    isPaseoOwnedWorktree: z.boolean().optional(),
    isDirty: z.boolean().nullable().optional(),
    aheadBehind: z
      .object({
        ahead: z.number(),
        behind: z.number(),
      })
      .nullable()
      .optional(),
    aheadOfOrigin: z.number().nullable().optional(),
    behindOfOrigin: z.number().nullable().optional(),
  })
  .optional()
  .nullable();

export const WorkspaceGitHubRuntimePayloadSchema = z
  .object({
    featuresEnabled: z.boolean().optional(),
    pullRequest: z
      .object({
        number: z.number().optional(),
        url: z.string(),
        title: z.string(),
        state: z.string(),
        baseRefName: z.string(),
        headRefName: z.string(),
        isMerged: z.boolean(),
        isDraft: z.boolean().optional(),
        mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]).catch("UNKNOWN").optional(),
        checks: z
          .array(
            z.object({
              name: z.string(),
              status: z.enum(["success", "failure", "pending", "skipped", "cancelled"]),
              url: z.string().nullable(),
              workflow: z.string().optional(),
              duration: z.string().optional(),
              // Open so future forge-neutral refinements remain parse-compatible.
              traits: z.array(z.string()).optional(),
            }),
          )
          .optional(),
        checksStatus: z.enum(["none", "pending", "success", "failure"]).optional(),
        reviewDecision: z.enum(["approved", "changes_requested", "pending"]).nullable().optional(),
        repoOwner: z.string().optional(),
        repoName: z.string().optional(),
        github: z.unknown().optional(),
      })
      .nullable()
      .optional(),
    error: z
      .object({
        message: z.string(),
      })
      .nullable()
      .optional(),
    refreshedAt: z.string().nullable().optional(),
  })
  .optional()
  .nullable();

export const WorkspaceGithubSchema = z.object({
  linkedWork: LinkedWorkSchema.nullish(),
  prFollow: PrFollowSchema.nullish(),
  agentId: z.string().nullish(),
  archiveAt: z.number().nullish(),
  archiveUrl: z.string().nullish(),
});
export const WorkspaceDescriptorPayloadSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    projectDisplayName: z.string(),
    // COMPAT(projectCustomName): added in v0.1.76, drop the optional gate when floor >= v0.1.76.
    // When the user has renamed a project, projectDisplayName carries the resolved
    // value (customName) and projectCustomName mirrors the raw override so the
    // settings UI can prefill its input and offer a "reset" action.
    projectCustomName: z.string().nullable().optional(),
    // Identifies the project's stored custom icon; null means automatic.
    // COMPAT(projectCustomIcon): added in v0.2.0, remove after 2027-01-20.
    projectCustomIconRevision: z.string().nullable().optional(),
    projectRootPath: z.string(),
    workspaceDirectory: z.string().optional(),
    github: WorkspaceGithubSchema.optional(),
    // COMPAT(worktreeSlug): added in v0.2.6, remove optional after 2027-01-31.
    // Present only for Paseo-owned worktrees; this is the basename of their root directory.
    worktreeSlug: z.string().optional(),
    initialBranch: z.string().optional(),
    projectKind: z.enum(["git", "non_git", "directory"]),
    // COMPAT(workspaces): keep legacy directory workspace kind parseable.
    workspaceKind: z.enum(["directory", "local_checkout", "checkout", "worktree"]),
    // Present only for sandboxed worktrees; absent means Agents write unconfined.
    sandbox: WorkspaceSandboxSchema.optional(),
    // Present (true) only for read-only workspaces, whose Agents cannot write
    // the project directory or the rest of the user's files.
    readOnly: z.boolean().optional(),
    // Present only for super workspaces, whose workspaceKind stays "directory":
    // shipped clients parse that enum as closed.
    superWorkspace: SuperWorkspaceSchema.optional(),
    name: z.string(),
    // COMPAT(workspaceTitles): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
    // When the user has titled a workspace, `name` carries the resolved value
    // (title) and `title` mirrors the raw override so the rename UI can prefill
    // its input and offer a "reset to branch name" action. Null means the name
    // is derived from the branch/directory.
    title: z.string().nullable().optional(),
    // COMPAT(workspacePinning): added in v0.1.107, remove optional after 2027-01-12.
    pinnedAt: z.string().nullable().optional(),
    // COMPAT(workspaceLabels): added in v0.5.0, remove optional after 2027-08-14.
    labels: z.array(z.string()).optional(),
    archivingAt: z.string().nullable().optional().default(null),
    status: WorkspaceStateBucketSchema,
    // Best-effort workspace status entry timestamp. Old daemons omit the
    // field; old clients treat missing and null equivalently. The transform
    // coerces a missing field to `null` so downstream code never has to
    // handle `undefined`.
    statusEnteredAt: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    activityAt: z.string().nullable(),
    diffStat: z
      .object({
        additions: z.number(),
        deletions: z.number(),
      })
      .nullable()
      .optional(),
    scripts: z.array(WorkspaceScriptPayloadSchema).default([]),
    gitRuntime: WorkspaceGitRuntimePayloadSchema,
    // COMPAT(githubRuntimeName): legacy wire-field name now carries
    // forge-neutral runtime data. Introduce and migrate to a neutral
    // forgeRuntime field before consumers stop using this name. Target cleanup
    // after 2027-01-17 once the supported client floor is >= v0.2.0.
    githubRuntime: WorkspaceGitHubRuntimePayloadSchema,
    // COMPAT(forge): added in v0.2.0-beta.1. Treat an absent forge as GitHub
    // until 2027-01-17; remove the consumer fallback once the supported daemon
    // floor is >= v0.2.0.
    forge: z.string().optional(),
    project: ProjectPlacementPayloadSchema.optional(),
    // COMPAT(directorySync): sequence of this latest directory projection.
    syncSeq: z.number().int().positive().optional(),
  })
  .transform((workspace) => ({
    ...workspace,
    workspaceDirectory: workspace.workspaceDirectory ?? workspace.projectRootPath,
  }));

export const AgentUpdateMessageSchema = z.object({
  type: z.literal("agent.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      agent: AgentSnapshotPayloadSchema,
      project: ProjectPlacementPayloadSchema.nullable().optional(),
      generation: z.string().optional(),
      seq: z.number().int().positive().optional(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      agentId: z.string(),
      generation: z.string().optional(),
      seq: z.number().int().positive().optional(),
    }),
  ]),
});

export const AgentStreamMessageSchema = z.object({
  type: z.literal("agent.stream"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    event: AgentStreamEventPayloadSchema,
    timestamp: z.string(),
    // Present for timeline events. Maps 1:1 to canonical in-memory timeline rows.
    seq: z.number().int().nonnegative().optional(),
    epoch: z.string().optional(),
  }),
});

export const AgentStatusMessageSchema = z.object({
  type: z.literal("agent_status"),
  payload: z.object({
    agentId: z.string(),
    status: z.string(),
    info: AgentSnapshotPayloadSchema,
  }),
});

export const AgentSearchMatchFieldSchema = z.enum(["workspace", "title", "branch", "project"]);

export const AgentSearchMatchSchema = z.object({
  field: AgentSearchMatchFieldSchema,
  ranges: z.array(
    z.object({
      start: z.number().int().nonnegative(),
      length: z.number().int().positive(),
    }),
  ),
});

const AgentDirectoryResponseEntrySchema = z.object({
  agent: AgentSnapshotPayloadSchema,
  project: ProjectPlacementPayloadSchema,
  // Legacy relevance metadata remains accepted from older daemons.
  // Current history responses use the requested chronological sort.
  searchScore: z.number().optional(),
  // Legacy server-generated highlights. Current clients highlight displayed text locally.
  searchMatches: z.array(AgentSearchMatchSchema).optional(),
  // COMPAT(directorySync): sequence of this latest directory projection.
  syncSeq: z.number().int().positive().optional(),
});

const AgentDirectoryPageInfoSchema = z.object({
  nextCursor: z.string().nullable(),
  prevCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

export const FetchAgentsResponseMessageSchema = z.object({
  type: z.literal("agent.list.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().nullable().optional(),
    entries: z.array(AgentDirectoryResponseEntrySchema),
    pageInfo: AgentDirectoryPageInfoSchema,
    sync: DirectorySyncMetadataSchema.optional(),
  }),
});

export const FetchAgentHistoryResponseMessageSchema = z.object({
  type: z.literal("agent.history.get.response"),
  payload: z.object({
    requestId: z.string(),
    entries: z.array(AgentDirectoryResponseEntrySchema),
    pageInfo: AgentDirectoryPageInfoSchema,
    // Older daemons truncate relevance-ranked searches instead of returning a cursor.
    searchTruncated: z.boolean().optional(),
  }),
});

export const FetchRecentProviderSessionsResponseMessageSchema = z.object({
  type: z.literal("provider.sessions.recent.list.response"),
  payload: z.object({
    requestId: z.string(),
    entries: z.array(RecentProviderSessionDescriptorPayloadSchema),
    filteredAlreadyImportedCount: z.number().int().nonnegative().optional(),
    providerErrors: z
      .array(
        z.object({
          provider: z.string(),
          message: z.string(),
        }),
      )
      .optional(),
  }),
});

export const ProviderSessionPreviewEntryPayloadSchema = z.object({
  key: z.string(),
  turnId: z.string().optional(),
  timestamp: z.string(),
  item: AgentTimelineItemPayloadSchema,
});

export const FetchProviderSessionPreviewResponseMessageSchema = z.object({
  type: z.literal("provider.sessions.preview.get.response"),
  payload: z.object({
    requestId: z.string(),
    providerId: z.string(),
    providerHandleId: z.string(),
    cwd: z.string(),
    title: z.string().nullable(),
    lastActivityAt: z.string(),
    /** The native cut contains an unfinished turn; observation only, never a writer claim. */
    active: z.boolean(),
    entries: z.array(ProviderSessionPreviewEntryPayloadSchema),
    /** Opaque continuation for the next older page of the same fixed cut. */
    olderCursor: z.string().nullable(),
    hasOlder: z.boolean(),
  }),
});

// COMPAT(workspaceProjects): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
// A project parent that has zero active workspaces. The sidebar renders the
// project row with a new-workspace child so projects persist after their last
// workspace is archived.
export const WorkspaceProjectDescriptorPayloadSchema = z.object({
  projectId: z.string(),
  // COMPAT(projectKey): added in v0.2.4 on 2026-07-28; remove optional after 2027-01-28.
  projectKey: z.string().optional(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable().optional(),
  // COMPAT(projectCustomIcon): added in v0.2.0, remove after 2027-01-20.
  projectCustomIconRevision: z.string().nullable().optional(),
  // Fingerprints the effective icon, including automatic discovery and the
  // absence of an icon. Clients may persist icon results against this value.
  // COMPAT(projectIconCache): added in v0.2.7, remove optional after 2027-02-12.
  projectIconRevision: z.string().optional(),
  projectRootPath: z.string(),
  projectKind: z.enum(["git", "non_git", "directory"]),
  // COMPAT(directorySync): sequence of this latest directory projection.
  syncSeq: z.number().int().positive().optional(),
});

export const FetchWorkspacesResponseMessageSchema = z.object({
  type: z.literal("workspace.list.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().nullable().optional(),
    entries: z.array(WorkspaceDescriptorPayloadSchema),
    // COMPAT(workspaceProjects): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
    // Project parents with no active workspaces. Old daemons omit it; old clients
    // ignore it. Only populated on the first page (no cursor).
    emptyProjects: z.array(WorkspaceProjectDescriptorPayloadSchema).optional().default([]),
    pageInfo: z.object({
      nextCursor: z.string().nullable(),
      prevCursor: z.string().nullable(),
      hasMore: z.boolean(),
    }),
    sync: DirectorySyncMetadataSchema.optional(),
  }),
});

export const WorkspaceGetResponseMessageSchema = z.object({
  type: z.literal("workspace.get.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    state: z.enum(["ready", "archived", "missing"]),
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
  }),
});

export const WorkspaceUpdateMessageSchema = z.object({
  type: z.literal("workspace.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      workspace: WorkspaceDescriptorPayloadSchema,
      generation: z.string().optional(),
      seq: z.number().int().positive().optional(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      id: z.string(),
      // COMPAT(workspaceProjects): added in v0.1.97, drop the optional gate when floor >= v0.1.97.
      // When archiving this workspace leaves its project with no active
      // workspaces, the daemon includes the project parent so the sidebar keeps
      // rendering it without waiting for a full re-hydration. Old daemons omit
      // it; old clients ignore it and surface the project on their next
      // workspace fetch instead.
      emptyProject: WorkspaceProjectDescriptorPayloadSchema.optional(),
      // Project removal is represented on the existing workspace update channel
      // so old clients can still parse the message and ignore the extra field.
      removedProjectId: z.string().optional(),
      generation: z.string().optional(),
      seq: z.number().int().positive().optional(),
    }),
  ]),
});

const WorkspaceLabelSyncMetadataSchema = z.object({
  mode: z.enum(["snapshot", "changes"]),
  generation: z.string(),
  headSeq: z.number().int().nonnegative(),
  removals: z.array(z.object({ name: z.string(), seq: z.number().int().positive() })),
});
export const WorkspaceLabelListResponseSchema = z.object({
  type: z.literal("workspace.label.list.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().optional(),
    labels: z.array(WorkspaceLabelDefinitionSchema),
    sync: WorkspaceLabelSyncMetadataSchema,
  }),
});
export const WorkspaceLabelUpdateSchema = z.object({
  type: z.literal("workspace.label.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      label: WorkspaceLabelDefinitionSchema,
      previousName: z.string().optional(),
      generation: z.string(),
      seq: z.number().int().positive(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      name: z.string(),
      generation: z.string(),
      seq: z.number().int().positive(),
    }),
  ]),
});
export const WorkspaceLabelAssignmentSetResponseSchema = z.object({
  type: z.literal("workspace.label.assignment.set.response"),
  payload: z.object({
    requestId: z.string(),
    label: WorkspaceLabelDefinitionSchema,
    workspaceLabels: z.array(z.string()),
  }),
});
export const WorkspaceLabelUpdateResponseSchema = z.object({
  type: z.literal("workspace.label.update.response"),
  payload: z.object({
    requestId: z.string(),
    label: WorkspaceLabelDefinitionSchema,
    affectedWorkspaceCount: z.number().int().nonnegative(),
  }),
});
export const WorkspaceLabelDeleteResponseSchema = z.object({
  type: z.literal("workspace.label.delete.response"),
  payload: z.object({
    requestId: z.string(),
    affectedWorkspaceCount: z.number().int().nonnegative(),
  }),
});
export const WorkspaceLabelDeleteInspectResponseSchema = z.object({
  type: z.literal("workspace.label.delete.inspect.response"),
  payload: z.object({
    requestId: z.string(),
    affectedWorkspaceCount: z.number().int().nonnegative(),
  }),
});

export const ProjectUpdateMessageSchema = z.object({
  type: z.literal("project.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      project: WorkspaceProjectDescriptorPayloadSchema,
      generation: z.string().optional(),
      seq: z.number().int().positive().optional(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      projectId: z.string(),
      generation: z.string().optional(),
      seq: z.number().int().positive().optional(),
    }),
  ]),
});

export const ProjectListResponseMessageSchema = z.object({
  type: z.literal("project.list.response"),
  payload: z.object({
    requestId: z.string(),
    projects: z.array(WorkspaceProjectDescriptorPayloadSchema),
    sync: DirectorySyncMetadataSchema.optional(),
  }),
});

const ShareVisitorSchema = z.object({
  shareId: z.string().uuid(),
  userId: z.string().uuid(),
  displayName: z.string().nullish(),
  deviceName: z.string().nullish(),
});

export const ShareListResponseSchema = z.object({
  type: z.literal("share.list.response"),
  payload: z.object({
    requestId: z.string(),
    shares: z.array(ShareSettingSchema),
    groups: z.array(ShareGroupSchema),
    verifiedClients: z.boolean().optional(),
    timelineVisits: z
      .array(
        ShareVisitorSchema.extend({
          deviceId: z.string().uuid().nullish(),
          openedAt: z.string(),
        }),
      )
      .optional(),
    recentDevices: z
      .array(
        ShareVisitorSchema.extend({
          deviceId: z.string().uuid(),
          lastSeenAt: z.string(),
        }),
      )
      .optional(),
  }),
});

export const ShareGroupsListResponseSchema = z.object({
  type: z.literal("share.groups.list.response"),
  payload: z.object({
    requestId: z.string(),
    groups: z.array(ShareGroupSchema),
  }),
});

export const ShareSetResponseSchema = z.object({
  type: z.literal("share.set.response"),
  payload: z.object({
    requestId: z.string(),
    share: ShareSettingSchema,
  }),
});

export const ShareRemoveResponseSchema = z.object({
  type: z.literal("share.remove.response"),
  payload: z.object({
    requestId: z.string(),
    resourceKind: ShareResourceKindSchema,
    resourceKey: z.string(),
    groupId: z.string().uuid().nullable().optional(),
    removed: z.boolean(),
  }),
});

export const ScriptStatusUpdateMessageSchema = z.object({
  type: z.literal("script_status_update"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    workspaceId: z.string(),
    scripts: z.array(WorkspaceScriptPayloadSchema),
  }),
});

export const WorkspaceSetupProgressMessageSchema = z.object({
  type: z.literal("workspace.setup.progress"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    workspaceId: z.string(),
    revision: z.number().int().nonnegative().optional(),
    status: z.enum(["running", "completed", "failed", "blocked"]),
    detail: WorktreeSetupDetailPayloadSchema,
    error: z.string().nullable(),
    blockedSource: z
      .object({
        kind: z.literal("change_request"),
        forge: z.string(),
        number: z.number().int().positive(),
        headRepository: z.string(),
      })
      .optional(),
  }),
});

export const WorkspaceSetupSnapshotSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  status: z.enum(["running", "completed", "failed", "blocked"]),
  detail: WorktreeSetupDetailPayloadSchema,
  error: z.string().nullable(),
  blockedSource: z
    .object({
      kind: z.literal("change_request"),
      forge: z.string(),
      number: z.number().int().positive(),
      headRepository: z.string(),
    })
    .optional(),
});

export const WorkspaceSetupSummarySchema = z.object({
  status: z.enum(["running", "completed", "failed", "blocked"]),
  hasCommands: z.boolean(),
  revision: z.number().int().nonnegative().optional(),
});
export const WorkspaceSetupStatusMessageSchema = z.object({
  type: z.literal("workspace_setup_status"),
  payload: WorkspaceSetupSummarySchema.extend({
    subscriptionId: z.string().optional(),
    workspaceId: z.string(),
  }),
});
export const WorkspaceSetupSummaryResponseSchema = z.object({
  type: z.literal("workspace.setup.summary.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    summary: WorkspaceSetupSummarySchema.nullable(),
  }),
});
export const WorkspaceSetupSubscribeResponseSchema = z.object({
  type: z.literal("workspace.setup.subscribe.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string(),
    workspaceId: z.string(),
    snapshot: WorkspaceSetupSnapshotSchema.nullable(),
  }),
});

export const WorkspaceSetupRunResponseMessageSchema = z.object({
  type: z.literal("workspace.setup.run.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    started: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const WorkspaceSetupStatusResponseMessageSchema = z.object({
  type: z.literal("workspace.setup.status.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    snapshot: WorkspaceSetupSnapshotSchema.nullable(),
  }),
});

export const OpenProjectResponseMessageSchema = z.object({
  type: z.literal("workspace.open.response"),
  payload: z.object({
    requestId: z.string(),
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    // Unknown codes from newer daemons degrade to null; clients fall back to `error`.
    errorCode: z.enum(["directory_not_found"]).nullish().catch(null),
  }),
});

export const ProjectAddResponseSchema = z.object({
  type: z.literal("project.add.response"),
  payload: z.object({
    requestId: z.string(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    errorCode: z.enum(["directory_not_found"]).nullish().catch(null),
  }),
});

export const ProjectCreateDirectoryResponseSchema = z.object({
  type: z.literal("project.create_directory.response"),
  payload: z.object({
    requestId: z.string(),
    directoryPath: z.string().nullable(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    // Error codes are open-ended on the wire so older clients can still parse
    // responses after a newer daemon learns another failure reason.
    errorCode: z.string().nullable(),
  }),
});

export const WorkspaceGithubSearchRepositoriesResponseSchema = z.object({
  type: z.literal("workspace.github.search_repositories.response"),
  payload: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("success"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      available: z.literal(true),
      error: z.null(),
    }),
    z.object({
      status: z.literal("unavailable"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      reason: z.literal("gh_missing"),
      available: z.literal(false),
      error: z.string(),
    }),
    z.object({
      status: z.literal("unauthenticated"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      available: z.literal(false),
      error: z.string(),
    }),
    z.object({
      status: z.literal("error"),
      requestId: z.string(),
      repositories: z.array(GithubRepositorySchema),
      available: z.literal(true),
      error: z.string(),
    }),
  ]),
});

export const ProjectGithubCloneResponseSchema = z.object({
  type: z.literal("project.github.clone.response"),
  payload: z.object({
    requestId: z.string(),
    repo: z.string().trim().min(MIN_REPOSITORY_PATH_LENGTH),
    checkoutPath: z.string().nullable(),
    project: WorkspaceProjectDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ProjectGithubCloneProgressPhaseSchema = z.enum([
  "starting",
  "counting",
  "compressing",
  "receiving",
  "resolving",
  "checkout",
  "registering",
]);

export const ProjectGithubCloneProgressMessageSchema = z.object({
  type: z.literal("project.github.clone.progress"),
  payload: z.object({
    requestId: z.string(),
    repo: z.string().trim().min(MIN_REPOSITORY_PATH_LENGTH),
    phase: ProjectGithubCloneProgressPhaseSchema,
    percent: z.number().int().min(0).max(100),
  }),
});

export type ProjectGithubCloneProgressMessage = z.infer<
  typeof ProjectGithubCloneProgressMessageSchema
>;

const WorkspaceScriptOperationPayloadSchema = z.object({
  requestId: z.string(),
  workspaceId: z.string(),
  scriptName: z.string().optional(),
  script: WorkspaceScriptPayloadSchema.nullable().optional(),
  scripts: z.array(WorkspaceScriptPayloadSchema).optional(),
  error: z.string().nullable(),
});

export const WorkspaceScriptListResponseMessageSchema = z.object({
  type: z.literal("workspace.script.list.response"),
  payload: WorkspaceScriptOperationPayloadSchema,
});

export const WorkspaceScriptStartResponseMessageSchema = z.object({
  type: z.literal("workspace.script.start.response"),
  payload: WorkspaceScriptOperationPayloadSchema,
});

export const WorkspaceScriptStopResponseMessageSchema = z.object({
  type: z.literal("workspace.script.stop.response"),
  payload: WorkspaceScriptOperationPayloadSchema,
});

// COMPAT(desktopEditorBridge): added in v0.1.88, remove after 2026-12-03 once old clients no longer parse daemon editor RPC responses.
export const LegacyListAvailableEditorsResponseMessageSchema = z.object({
  type: z.literal("editor.available.list.response"),
  payload: z.object({
    requestId: z.string(),
    editors: z.array(
      z.object({
        id: z.string().trim().min(1),
        label: z.string(),
      }),
    ),
    error: z.string().nullable(),
  }),
});

export const LegacyOpenInEditorResponseMessageSchema = z.object({
  type: z.literal("editor.open.response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const ArchiveWorkspaceResponseMessageSchema = z.object({
  type: z.literal("workspace.archive.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    archivedAt: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const FetchAgentResponseMessageSchema = z.object({
  type: z.literal("agent.get.response"),
  payload: z.object({
    requestId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    project: ProjectPlacementPayloadSchema.nullable().optional(),
    error: z.string().nullable(),
  }),
});

export const AgentTimelineExportResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.export.response"),
  payload: AgentTimelineExportResultSchema.extend({ requestId: z.string() }),
});
export type AgentTimelineExportResponseMessage = z.infer<
  typeof AgentTimelineExportResponseMessageSchema
>;

export const AgentTimelineExportCancelResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.export.cancel.response"),
  payload: AgentTimelineExportCancelResultSchema.extend({
    requestId: z.string(),
  }),
});
export type AgentTimelineExportCancelResponseMessage = z.infer<
  typeof AgentTimelineExportCancelResponseMessageSchema
>;
const AgentTimelineSeqRangeSchema = z.object({
  startSeq: z.number().int().nonnegative(),
  endSeq: z.number().int().nonnegative(),
});

export const AgentTimelineEntryPayloadSchema = z.object({
  provider: AgentProviderSchema,
  item: AgentTimelineItemPayloadSchema,
  turnId: z.string().optional(),
  timestamp: z.string(),
  seqStart: z.number().int().nonnegative(),
  seqEnd: z.number().int().nonnegative(),
  sourceSeqRanges: z.array(AgentTimelineSeqRangeSchema),
  collapsed: z.array(z.enum(["assistant_merge", "reasoning_merge", "tool_lifecycle", "identity"])),
});

export const FetchAgentTimelineResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.get.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    agentRunning: z.boolean().optional(),
    direction: z.enum(["tail", "before", "after"]),
    projection: z.enum(["projected", "canonical"]),
    epoch: z.string(),
    reset: z.boolean(),
    staleCursor: z.boolean(),
    gap: z.boolean(),
    window: z.object({
      minSeq: z.number().int().nonnegative(),
      maxSeq: z.number().int().nonnegative(),
      nextSeq: z.number().int().nonnegative(),
    }),
    startCursor: AgentTimelineCursorSchema.nullable(),
    endCursor: AgentTimelineCursorSchema.nullable(),
    hasOlder: z.boolean(),
    hasNewer: z.boolean(),
    mergeWindow: z.boolean().optional(),
    historyNeedsRefresh: z.boolean().optional(),
    taskSnapshot: z
      .union([
        z.object({
          epoch: z.string(),
          seq: z.number().int().nonnegative(),
          items: z.array(AgentTaskItemPayloadSchema),
        }),
        z.object({
          epoch: z.string(),
          seq: z.number().int().nonnegative(),
          entrySeq: z.number().int().nonnegative(),
        }),
      ])
      .nullable()
      .optional(),
    entries: z.array(AgentTimelineEntryPayloadSchema),
    error: z.string().nullable(),
  }),
});

export const AgentTimelineReplacementMessageSchema = z.object({
  type: z.literal("agent.timeline.replacement"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    epoch: z.string(),
  }),
});

export const AgentTimelineSearchResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.search.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    epoch: z.string(),
    locations: z.array(
      z.object({
        seq: z.number().int().nonnegative(),
        role: z.enum(["user", "assistant"]),
        // Estimated occurrences in the message; the client verifies against rendered text.
        // COMPAT(timelineSearchCount): added in v0.2.11, remove optional after 2027-09-22.
        count: z.number().int().positive().optional(),
      }),
    ),
    nextCursor: z.number().int().nonnegative().nullable(),
    error: z.string().nullable(),
  }),
});

export const AgentTimelineListPromptsResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.list_prompts.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    epoch: z.string(),
    prompts: z.array(
      z.object({
        seq: z.number().int().nonnegative(),
        timestamp: z.string(),
        preview: z.string(),
      }),
    ),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentDescriptorPayloadSchema = z.object({
  id: z.string(),
  parentAgentId: z.string(),
  // COMPAT(providerSubagentNesting): added in v0.7, remove optional after 2027-03-04.
  parentSubagentId: z.string().nullable().optional(),
  provider: AgentProviderSchema,
  title: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(["running", "completed", "failed", "canceled"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  toolCallId: z.string().nullable(),
  cwd: z.string().nullable().optional(),
  // Compact provider-owned context for the shared track. Providers choose what belongs here and
  // format it for display; clients must not parse provider-specific facts out of this string.
  subtitle: z.string().nullable().optional(),
});

export type ProviderSubagentDescriptorPayload = z.infer<
  typeof ProviderSubagentDescriptorPayloadSchema
>;

export const SubagentListResponseMessageSchema = z.object({
  type: z.literal("agent.subagents.list.response"),
  payload: z.object({
    requestId: z.string(),
    parentAgentId: z.string(),
    agents: z.array(AgentSnapshotPayloadSchema),
    error: z.string().nullable(),
  }),
});

export const SubagentGuideReceiptPayloadSchema = z.object({
  requestId: z.string(),
  parentAgentId: z.string(),
  childAgentId: z.string(),
  disposition: z.enum(["accepted", "not_running"]),
  error: z.string().nullable(),
});
export type SubagentGuideReceiptPayload = z.infer<typeof SubagentGuideReceiptPayloadSchema>;

export const SubagentGuideResponseMessageSchema = z.object({
  type: z.literal("agent.subagents.guide.response"),
  payload: SubagentGuideReceiptPayloadSchema,
});

export const SubagentStopReceiptPayloadSchema = z.object({
  requestId: z.string(),
  parentAgentId: z.string(),
  childAgentId: z.string(),
  disposition: z.enum(["cancelled", "not_running"]),
  error: z.string().nullable(),
});
export type SubagentStopReceiptPayload = z.infer<typeof SubagentStopReceiptPayloadSchema>;

export const SubagentStopResponseMessageSchema = z.object({
  type: z.literal("agent.subagents.stop.response"),
  payload: SubagentStopReceiptPayloadSchema,
});

export const ProviderSubagentListResponseMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.list.response"),
  payload: z.object({
    requestId: z.string(),
    parentAgentId: z.string(),
    subagents: z.array(ProviderSubagentDescriptorPayloadSchema),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentTimelineResponseMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.timeline.get.response"),
  payload: z.object({
    requestId: z.string(),
    parentAgentId: z.string(),
    subagentId: z.string(),
    provider: AgentProviderSchema.nullable(),
    direction: z.enum(["tail", "before", "after"]),
    epoch: z.string(),
    projection: z.literal("projected").optional(),
    startCursor: AgentTimelineCursorSchema.nullable().optional(),
    endCursor: AgentTimelineCursorSchema.nullable().optional(),
    reset: z.boolean(),
    staleCursor: z.boolean(),
    gap: z.boolean(),
    window: z.object({
      minSeq: z.number().int().nonnegative(),
      maxSeq: z.number().int().nonnegative(),
      nextSeq: z.number().int().nonnegative(),
    }),
    hasOlder: z.boolean(),
    hasNewer: z.boolean(),
    rows: z.array(
      z.object({
        item: AgentTimelineItemPayloadSchema,
        timestamp: z.string(),
        seq: z.number().int().nonnegative(),
        seqStart: z.number().int().nonnegative().optional(),
        seqEnd: z.number().int().nonnegative().optional(),
        sourceSeqRanges: z
          .array(
            z.object({
              startSeq: z.number().int().nonnegative(),
              endSeq: z.number().int().nonnegative(),
            }),
          )
          .optional(),
      }),
    ),
    error: z.string().nullable(),
  }),
});

export const ProviderSubagentUpdateMessageSchema = z.object({
  type: z.literal("agent.provider_subagents.update"),
  payload: z.discriminatedUnion("kind", [
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("upsert"),
      subagent: ProviderSubagentDescriptorPayloadSchema,
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("timeline"),
      parentAgentId: z.string(),
      subagentId: z.string(),
      provider: AgentProviderSchema,
      item: AgentTimelineItemPayloadSchema,
      timestamp: z.string(),
      seq: z.number().int().nonnegative(),
      epoch: z.string(),
    }),
    z.object({
      subscriptionId: z.string().optional(),
      kind: z.literal("remove"),
      parentAgentId: z.string(),
      subagentId: z.string(),
    }),
  ]),
});

export const SetAgentTimelineSubscriptionResponseMessageSchema = z.object({
  type: z.literal("agent.timeline.set_subscription.response"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentIds: z.array(z.string()),
    requestId: z.string(),
  }),
});

export const AgentAttentionRequiredMessageSchema = z.object({
  type: z.literal("agent.attention.required"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    reason: z.enum(["finished", "error", "permission"]),
    timestamp: z.string(),
    shouldNotify: z.boolean(),
    // Set when the Host mutes this attention: the Agent is unread but nothing notifies.
    muted: z.boolean().optional(),
    notification: z
      .object({
        title: z.string(),
        body: z.string(),
        data: z.object({
          serverId: z.string(),
          workspaceId: z.string().optional(),
          agentId: z.string(),
          reason: z.enum(["finished", "error", "permission"]),
        }),
      })
      .optional(),
  }),
});

export const AgentForkContextResponseMessageSchema = z.object({
  type: z.literal("agent.fork_context.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    attachment: TextAttachmentSchema.nullable(),
    itemCount: z.number().int().nonnegative(),
    boundaryMessageId: z.string().nullable(),
    boundaryCursor: AgentTimelineCursorSchema.nullable().optional(),
    error: z.string().nullable(),
  }),
});

export const AgentContextCompactResponseMessageSchema = z.object({
  type: z.literal("agent.context.compact.response"),
  payload: z.object({
    requestId: z.string(),
    summary: z.string(),
  }),
});

export const CancelAgentResponseMessageSchema = z.object({
  type: z.literal("agent.cancel.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    error: z.string().nullable().optional(),
  }),
});

export const ClearAgentAttentionResponseMessageSchema = z.object({
  type: z.literal("clear_agent_attention_response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string().or(z.array(z.string())),
    agents: z.array(AgentSnapshotPayloadSchema),
  }),
});

export const CreationSnapshotSchema = z.object({
  kind: z.enum(["workspace", "agent"]),
  idempotencyKey: z.string(),
  revision: z.number().int().nonnegative(),
  phase: z.enum([
    "accepted",
    "workspace_ready",
    "agent_ready",
    "prompt_started",
    "completed",
    "failed",
  ]),
  workspaceId: z.string().nullable(),
  agentId: z.string().nullable(),
  workspace: WorkspaceDescriptorPayloadSchema.optional(),
  agent: AgentSnapshotPayloadSchema.optional(),
  error: z.string().nullable(),
  setupSkippedReason: z.string().optional(),
  errorCode: z.string().optional(),
  failedStage: z.enum(["workspace", "agent", "prompt"]).optional(),
  outcomeUnknown: z.boolean().optional(),
});
export type CreationSnapshot = z.infer<typeof CreationSnapshotSchema>;

export const WorkspaceCreationUpdateSchema = z.object({
  type: z.literal("workspace.create.update"),
  payload: CreationSnapshotSchema.extend({
    subscriptionId: z.string().optional(),
  }),
});
export const AgentCreationUpdateSchema = WorkspaceCreationUpdateSchema.extend({
  type: z.literal("agent.create.update"),
});
export const CreationSubscribeResponseSchema = z.object({
  type: z.literal("creation.subscribe.response"),
  payload: z.object({
    requestId: z.string(),
    subscriptionId: z.string().optional(),
    snapshot: CreationSnapshotSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export const AgentCreateResponseSchema = z.object({
  type: z.literal("agent.create.response"),
  payload: z.object({
    requestId: z.string(),
    agent: AgentSnapshotPayloadSchema.nullable(),
    error: z.string().nullable(),
    creation: CreationSnapshotSchema.optional(),
  }),
});

export const WorkspaceCreateResponseSchema = z.object({
  type: z.literal("workspace.create.response"),
  payload: z.object({
    agent: AgentSnapshotPayloadSchema.nullish().transform((value) => value ?? undefined),
    creation: CreationSnapshotSchema.optional(),
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    setupTerminalId: z.string().nullable(),
    setupSkippedReason: z.string().optional(),
    error: z.string().nullable(),
    errorCode: z.string().optional(),
    requestId: z.string(),
  }),
});

export const WorkspaceClearAttentionResponseSchema = z.object({
  type: z.literal("workspace.clear_attention.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.union([z.string(), z.array(z.string())]),
    clearedAgentIds: z.array(z.string()),
    results: z.array(
      z.object({
        workspaceId: z.string(),
        clearedAgentIds: z.array(z.string()),
        success: z.boolean(),
        error: z.string().nullable(),
      }),
    ),
    success: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const WorkspaceMarkUnreadResponseSchema = z.object({
  type: z.literal("workspace.mark_unread.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    markedAgentId: z.string().nullable(),
    success: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const SendAgentMessageResponseMessageSchema = z.object({
  type: z.literal("agent.message.send.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    accepted: z.boolean(),
    error: z.string().nullable(),
    messageId: z.string().optional(),
    placement: AgentMessagePlacementSchema.optional(),
  }),
});

export const UpdateAgentQueueResponseMessageSchema = z.object({
  type: z.literal("agent.queue.update.response"),
  payload: z.object({
    requestId: z.string(),
    agentId: z.string(),
    accepted: z.boolean(),
    code: AgentQueueUpdateErrorCodeSchema.optional(),
    error: z.string().nullable(),
    queue: AgentInputQueueSchema,
  }),
});
export type UpdateAgentQueueResponseMessage = z.infer<typeof UpdateAgentQueueResponseMessageSchema>;

export const WaitForFinishResponseMessageSchema = z.object({
  type: z.literal("agent.finish.wait.response"),
  payload: z.object({
    requestId: z.string(),
    status: z.enum(["idle", "error", "permission", "timeout"]),
    final: AgentSnapshotPayloadSchema.nullable(),
    error: z.string().nullable(),
    lastMessage: z.string().nullable(),
  }),
});

export const GetDaemonConfigResponseMessageSchema = z.object({
  type: z.literal("daemon.config.get.response"),
  payload: z
    .object({
      requestId: z.string(),
      config: MutableDaemonConfigSchema,
    })
    .passthrough(),
});

export const DaemonGetStatusResponseSchema = z.object({
  type: z.literal("daemon.get_status.response"),
  payload: z
    .object({
      requestId: z.string(),
      serverId: z.string(),
      version: z.string().nullable().optional(),
      pid: z.number(),
      nodePath: z.string(),
      startedAt: z.string().nullable().optional(),
      listen: z.string().nullable(),
      relay: z
        .object({
          enabled: z.boolean(),
          endpoint: z.string(),
          publicEndpoint: z.string(),
          useTls: z.boolean(),
          publicUseTls: z.boolean(),
        })
        .nullable()
        .optional(),
      providers: z.array(
        z.object({
          provider: z.string(),
          available: z.boolean(),
          error: z.string().nullable().optional(),
        }),
      ),
    })
    .passthrough(),
});

export const DaemonConfigReloadResponseSchema = z.object({
  type: z.literal("daemon.config.reload.response"),
  payload: z
    .object({
      requestId: z.string(),
      appliedPaths: z.array(z.string()),
      restartRequiredPaths: z.array(z.string()),
      overrideControlledPaths: z.array(z.string()),
    })
    .passthrough(),
});

export const DiagnosticsResponseSchema = z.object({
  type: z.literal("diagnostics.response"),
  payload: z
    .object({
      requestId: z.string(),
      diagnostic: z.string(),
    })
    .passthrough(),
});

export const SetDaemonConfigResponseMessageSchema = z.object({
  type: z.literal("daemon.config.set.response"),
  payload: z
    .object({
      requestId: z.string(),
      config: MutableDaemonConfigSchema,
    })
    .passthrough(),
});

export const ReadProjectConfigResponseMessageSchema = z.object({
  type: z.literal("project.config.read.response"),
  // zod-aot 0.2.0 miscompiles boolean discriminators as string options
  // (`"true"`/`"false"`), so keep this sequential until upstream fixes it.
  payload: z.union([
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(true),
      config: PaseoConfigRawSchema.nullable(),
      revision: PaseoConfigRevisionSchema.nullable(),
      hasUncommittedWorktreeSetupChanges: z.boolean().optional(),
    }),
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(false),
      error: ProjectConfigRpcErrorSchema,
    }),
  ]),
});

export const WriteProjectConfigResponseMessageSchema = z.object({
  type: z.literal("project.config.write.response"),
  // zod-aot 0.2.0 miscompiles boolean discriminators as string options
  // (`"true"`/`"false"`), so keep this sequential until upstream fixes it.
  payload: z.union([
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(true),
      config: PaseoConfigRawSchema,
      revision: PaseoConfigRevisionSchema,
      hasUncommittedWorktreeSetupChanges: z.boolean().optional(),
    }),
    z.object({
      requestId: z.string(),
      repoRoot: z.string(),
      ok: z.literal(false),
      error: ProjectConfigRpcErrorSchema,
    }),
  ]),
});

export const AgentPermissionRequestMessageSchema = z.object({
  type: z.literal("agent.permission.request"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    request: AgentPermissionRequestPayloadSchema,
  }),
});

export const AgentPermissionResolvedMessageSchema = z.object({
  type: z.literal("agent.permission.resolved"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    agentId: z.string(),
    requestId: z.string(),
    resolution: AgentPermissionResponseSchema,
  }),
});

export const AgentDeletedMessageSchema = z.object({
  type: z.literal("agent.delete.response"),
  payload: z.object({
    agentId: z.string(),
    requestId: z.string(),
  }),
});

export const AgentArchivedMessageSchema = z.object({
  type: z.literal("agent.archive.response"),
  payload: z.object({
    agentId: z.string(),
    archivedAt: z.string(),
    requestId: z.string(),
  }),
});

const CloseItemsAgentResultSchema = z.object({
  agentId: z.string(),
  archivedAt: z.string(),
});

const CloseItemsTerminalResultSchema = z.object({
  terminalId: z.string(),
  success: z.boolean(),
});

export const CloseItemsResponseSchema = z.object({
  type: z.literal("agent.items.close.response"),
  payload: z.object({
    agents: z.array(CloseItemsAgentResultSchema),
    terminals: z.array(CloseItemsTerminalResultSchema),
    requestId: z.string(),
  }),
});

const AheadBehindSchema = z.object({
  ahead: z.number(),
  behind: z.number(),
});

const CheckoutStatusCommonSchema = z.object({
  cwd: z.string(),
  error: CheckoutErrorSchema.nullable(),
  requestId: z.string(),
  // Separate from upstreamRef: the workspace CTA compares the same-named branch.
  branchStatus: z
    .object({
      headSha: z.string().nullable(),
      hasConflicts: z.boolean(),
      remoteRef: z.string().nullable(),
      aheadBehind: AheadBehindSchema.nullable(),
    })
    .nullable()
    .optional(),
  // The full ref currentBranch tracks, as git resolves `<branch>@{upstream}`:
  // "refs/remotes/origin/main", "refs/remotes/upstream/main" on a fork, or a
  // "refs/heads/..." ref for a branch tracking a local branch. Null when there is no
  // upstream. Clients use it verbatim — the remote is not necessarily origin and the
  // upstream branch name is not necessarily currentBranch, so composing one is wrong.
  // aheadOfOrigin/behindOfOrigin are measured against exactly this ref.
  upstreamRef: z.string().nullable().optional(),
});

const CheckoutStatusNotGitSchema = CheckoutStatusCommonSchema.extend({
  isGit: z.literal(false),
  isPaseoOwnedWorktree: z.literal(false),
  repoRoot: z.null(),
  currentBranch: z.null(),
  isDirty: z.null(),
  baseRef: z.null(),
  aheadBehind: z.null(),
  aheadOfOrigin: z.null(),
  behindOfOrigin: z.null(),
  hasRemote: z.boolean(),
  remoteUrl: z.null(),
});

const CheckoutStatusGitNonPaseoSchema = CheckoutStatusCommonSchema.extend({
  isGit: z.literal(true),
  isPaseoOwnedWorktree: z.literal(false),
  repoRoot: z.string(),
  mainRepoRoot: z.string().nullable().optional().default(null),
  currentBranch: z.string().nullable(),
  isDirty: z.boolean(),
  baseRef: z.string().nullable(),
  aheadBehind: AheadBehindSchema.nullable(),
  aheadOfOrigin: z.number().nullable(),
  behindOfOrigin: z.number().nullable(),
  hasRemote: z.boolean(),
  remoteUrl: z.string().nullable(),
});

const CheckoutStatusGitPaseoSchema = CheckoutStatusCommonSchema.extend({
  isGit: z.literal(true),
  isPaseoOwnedWorktree: z.literal(true),
  repoRoot: z.string(),
  mainRepoRoot: z.string(),
  currentBranch: z.string().nullable(),
  isDirty: z.boolean(),
  baseRef: z.string(),
  aheadBehind: AheadBehindSchema.nullable(),
  aheadOfOrigin: z.number().nullable(),
  behindOfOrigin: z.number().nullable(),
  hasRemote: z.boolean(),
  remoteUrl: z.string().nullable(),
});

export const CheckoutStatusResponseSchema = z.object({
  type: z.literal("checkout.status.get.response"),
  payload: z.union([
    CheckoutStatusNotGitSchema,
    CheckoutStatusGitNonPaseoSchema,
    CheckoutStatusGitPaseoSchema,
  ]),
});

const CheckoutPrGithubAutoMergeRequestSchema = z
  .object({
    enabledAt: z.string().nullable().optional().default(null),
    mergeMethod: z.string().nullable().optional().default(null),
    enabledBy: z.string().nullable().optional().default(null),
  })
  .nullable()
  .optional()
  .default(null);

const CheckoutPrGithubRepositoryPolicySchema = z
  .object({
    autoMergeAllowed: z.boolean().optional().default(false),
    mergeCommitAllowed: z.boolean().optional().default(false),
    squashMergeAllowed: z.boolean().optional().default(false),
    rebaseMergeAllowed: z.boolean().optional().default(false),
    viewerDefaultMergeMethod: z.string().nullable().optional().default(null),
  })
  .optional()
  .default({
    autoMergeAllowed: false,
    mergeCommitAllowed: false,
    squashMergeAllowed: false,
    rebaseMergeAllowed: false,
    viewerDefaultMergeMethod: null,
  });

const CheckoutPrGithubStatusObjectSchema = z.object({
  mergeStateStatus: z.string().nullable().optional().default(null),
  autoMergeRequest: CheckoutPrGithubAutoMergeRequestSchema,
  viewerCanEnableAutoMerge: z.boolean().optional().default(false),
  viewerCanDisableAutoMerge: z.boolean().optional().default(false),
  viewerCanMergeAsAdmin: z.boolean().optional().default(false),
  viewerCanUpdateBranch: z.boolean().optional().default(false),
  repository: CheckoutPrGithubRepositoryPolicySchema,
  isMergeQueueEnabled: z.boolean().optional().default(false),
  isInMergeQueue: z.boolean().optional().default(false),
});

const CheckoutPrGithubStatusSchema = CheckoutPrGithubStatusObjectSchema.optional();

// The open facts envelope for forge-specific PR facts. Permanent — non-GitHub
// forges deliver their native facts through it. The transitional piece is the
// `github` mirror above, which stays populated for clients predating this
// envelope; see COMPAT(forgeSpecific) in status-projection.ts for the shim.
//
// NOTE: `forgeSpecific.forge` is a FACTS-FAMILY tag, not the workspace brand id.
// The whole Gitea family (gitea, forgejo, codeberg) emits `forge: "gitea"` here
// because they share one facts shape, while the top-level `forge` above carries
// the specific brand. Validation of family-specific payloads happens at runtime
// in the consumer that knows that forge family.
const CheckoutPrForgeSpecificSchema = z.unknown().optional();

export const CheckoutPrStatusSchema = z.object({
  // COMPAT(forge): added in v0.2.0-beta.1. Remove the GitHub default after
  // 2027-01-17 once the supported daemon floor is >= v0.2.0.
  forge: z.string().optional().default("github"),
  projectPath: z.string().optional(),
  number: z.number().optional(),
  url: z.string(),
  title: z.string(),
  state: z.string(),
  baseRefName: z.string(),
  headRefName: z.string(),
  headSha: z.string().nullable().optional(),
  isMerged: z.boolean(),
  isDraft: z.boolean().optional().default(false),
  mergeable: z
    .enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"])
    .catch("UNKNOWN")
    .optional()
    .default("UNKNOWN"),
  checks: z
    .array(
      z.object({
        name: z.string(),
        status: z.string(),
        url: z.string().nullable(),
        workflow: z.string().optional(),
        /**
         * Formatted by the forge adapter: how long a finished check took, or how long a
         * running one has been going. Raw timestamps stay off the wire.
         */
        duration: z.string().optional(),
        checkRunId: z.number().optional(),
        workflowRunId: z.number().optional(),
        // Open so future forge-neutral refinements remain parse-compatible.
        traits: z.array(z.string()).optional(),
      }),
    )
    .optional()
    .default([]),
  checksStatus: z.string().optional(),
  reviewDecision: z.string().nullable().optional(),
  repoOwner: z.string().optional(),
  repoName: z.string().optional(),
  github: CheckoutPrGithubStatusSchema,
  forgeSpecific: CheckoutPrForgeSpecificSchema,
});

// Why a forge's PR/MR features are (un)available, so the client can offer the
// precise next step instead of a generic dead-end. Kept open on the wire so
// feature consumers can ignore values introduced by newer daemons.
export type ForgeAuthState =
  | "authenticated"
  | "unauthenticated"
  | "cli_missing"
  | "no_remote"
  | "error";

export const ForgeAuthStateSchema = z.unknown().optional();

const CheckoutPrStatusPayloadSchema = z.object({
  cwd: z.string(),
  status: CheckoutPrStatusSchema.nullable(),
  githubFeaturesEnabled: z.boolean(),
  // COMPAT(forgeAuthState): added in v0.2.0-beta.1. Remove the legacy
  // githubFeaturesEnabled normalization after 2027-01-17 once the supported
  // daemon floor is >= v0.2.0.
  authState: ForgeAuthStateSchema,
  // COMPAT(forge): added in v0.2.0-beta.1. Remove the GitHub default after
  // 2027-01-17 once the supported daemon floor is >= v0.2.0.
  forge: z.string().optional().default("github"),
  error: CheckoutErrorSchema.nullable(),
  requestId: z.string(),
});

const CheckoutStatusUpdateMetadataSchema = z.object({
  subscriptionId: z.string().optional(),
  prStatus: CheckoutPrStatusPayloadSchema.optional(),
});

export const CheckoutStatusUpdateSchema = z.object({
  type: z.literal("checkout.status.update"),
  payload: z
    .union([
      CheckoutStatusNotGitSchema,
      CheckoutStatusGitNonPaseoSchema,
      CheckoutStatusGitPaseoSchema,
    ])
    .and(CheckoutStatusUpdateMetadataSchema),
});

const CheckoutDiffSubscriptionPayloadSchema = z.object({
  subscriptionId: z.string(),
  cwd: z.string(),
  files: z.array(ParsedDiffFileSchema),
  error: CheckoutErrorSchema.nullable(),
  // COMPAT(diffTooLarge): added in v0.2.4, keep optional until the daemon floor is v0.2.4.
  diffTooLarge: z.boolean().optional(),
});

export const SubscribeCheckoutDiffResponseSchema = z.object({
  type: z.literal("checkout.diff.subscribe.response"),
  payload: CheckoutDiffSubscriptionPayloadSchema.extend({
    requestId: z.string(),
  }),
});

export const CheckoutDiffGetResponseSchema = z.object({
  type: z.literal("checkout.diff.get.response"),
  payload: CheckoutDiffSubscriptionPayloadSchema.omit({
    subscriptionId: true,
  }).extend({
    requestId: z.string(),
  }),
});

export const CheckoutDiffUpdateSchema = z.object({
  type: z.literal("checkout.diff.update"),
  payload: CheckoutDiffSubscriptionPayloadSchema,
});

export const CheckoutCommitResponseSchema = z.object({
  type: z.literal("checkout.commit.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutMergeResponseSchema = z.object({
  type: z.literal("checkout.merge.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutMergeFromBaseResponseSchema = z.object({
  type: z.literal("checkout.merge_from_base.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutResetWorkspaceResponseSchema = z.object({
  type: z.literal("checkout.reset_workspace.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutPullResponseSchema = z.object({
  type: z.literal("checkout.pull.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutSetBaseResponseSchema = z.object({
  type: z.literal("checkout.set_base.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutRebaseResponseSchema = z.object({
  type: z.literal("checkout.rebase.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutPushResponseSchema = z.object({
  type: z.literal("checkout.push.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutRefreshResponseSchema = z.object({
  type: z.literal("checkout.refresh.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutPrCreateResponseSchema = z.object({
  type: z.literal("checkout.pr.create.response"),
  payload: z.object({
    cwd: z.string(),
    url: z.string().nullable(),
    number: z.number().nullable(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutPrMergeResponseSchema = z.object({
  type: z.literal("checkout.pr.merge.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutPrUpdateResponseSchema = CheckoutPrMergeResponseSchema.extend({
  type: z.literal("checkout.pr.update.response"),
});

export const CheckoutForgeSetAutoMergeResponseSchema = z.object({
  type: z.literal("checkout.forge.set_auto_merge.response"),
  payload: z.object({
    cwd: z.string(),
    enabled: z.boolean(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

// COMPAT(githubAutoMergeRpc): legacy RPC retained when
// checkout.forge.set_auto_merge.* shipped in v0.2.0-beta.1. Stop serving and
// consuming it after 2027-01-17 once client and daemon floors are >= v0.2.0.
export const CheckoutGithubSetAutoMergeResponseSchema = z.object({
  type: z.literal("checkout.github.set_auto_merge.response"),
  payload: z.object({
    cwd: z.string(),
    enabled: z.boolean(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutDiscardChangesResponseSchema = z.object({
  type: z.literal("checkout.discard_changes.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutCommitsListResponseSchema = z.object({
  type: z.literal("checkout.commits.list.response"),
  payload: z.object({
    cwd: z.string(),
    baseRef: z.string().nullable(),
    commits: z.array(CheckoutCommitSchema),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutCommitFileDiffResponseSchema = z.object({
  type: z.literal("checkout.commits.file_diff.response"),
  payload: z.object({
    cwd: z.string(),
    sha: z.string(),
    path: z.string(),
    // null when the file is absent from the commit or carries no textual diff
    // (e.g. binary-only changes).
    file: ParsedDiffFileSchema.nullable(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

const CheckoutGithubCheckAnnotationSchema = z.object({
  path: z.string().optional(),
  startLine: z.number().optional(),
  endLine: z.number().optional(),
  annotationLevel: z.string().optional(),
  message: z.string().optional(),
  title: z.string().optional(),
  rawDetails: z.string().optional(),
});

const CheckoutGithubCheckJobSchema = z.object({
  jobId: z.number(),
  name: z.string(),
  status: z.string().nullable().optional(),
  conclusion: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  logTail: z.string().optional(),
  logTruncated: z.boolean().optional(),
});

// Statuses stay open strings so future forge values cannot break parsing.
const CheckoutPipelineJobSchema = z.object({
  id: z.number(),
  name: z.string(),
  stage: z.string(),
  status: z.string(),
  // COMPAT(pipelineRawStatus): no client reads this, but peers <= v0.2.0-rc.1
  // validate it as required, so daemons must keep emitting it. Optional since
  // this schema so future daemons may omit it; delete the field and its
  // emission after 2027-01-17 once the supported client floor is >= v0.2.0.
  rawStatus: z.string().optional(),
  url: z.string().nullable().optional().default(null),
  allowFailure: z.boolean().optional().default(false),
  durationSeconds: z.number().nullable().optional().default(null),
});

const CheckoutPipelineStageSchema = z.object({
  name: z.string(),
  status: z.string(),
  jobs: z.array(CheckoutPipelineJobSchema).optional().default([]),
});

const CheckoutPipelineSchema = z.object({
  id: z.number(),
  status: z.string(),
  // COMPAT(pipelineRawStatus): see CheckoutPipelineJobSchema.rawStatus.
  rawStatus: z.string().optional(),
  url: z.string().nullable().optional().default(null),
  ref: z.string().nullable().optional().default(null),
  sha: z.string().nullable().optional().default(null),
  stages: z.array(CheckoutPipelineStageSchema).optional().default([]),
});

export const CheckoutGithubCheckDetailsSchema = z.object({
  logTail: z.string().optional(),
  logTruncated: z.boolean().optional(),
  checkRunId: z.number(),
  workflowRunId: z.number().nullable().optional(),
  name: z.string(),
  status: z.string().nullable().optional(),
  conclusion: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  detailsUrl: z.string().nullable().optional(),
  output: z
    .object({
      title: z.string().nullable().optional(),
      summary: z.string().nullable().optional(),
      text: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  steps: z
    .array(z.object({ name: z.string(), status: z.string(), duration: z.string().nullable() }))
    .optional(),
  annotations: z.array(CheckoutGithubCheckAnnotationSchema).optional().default([]),
  failedJobs: z.array(CheckoutGithubCheckJobSchema).optional().default([]),
  truncated: z.boolean().optional().default(false),
  // No default: server CheckDetails keeps this optional and GitHub leaves it absent.
  pipeline: CheckoutPipelineSchema.nullable().optional(),
});

export const CheckoutCheckDetailsSchema = CheckoutGithubCheckDetailsSchema;

export const CheckoutForgeGetCheckDetailsResponseSchema = z.object({
  type: z.literal("checkout.forge.get_check_details.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    details: CheckoutCheckDetailsSchema.nullable().optional().default(null),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

// COMPAT(githubCheckDetailsRpc): legacy RPC retained when
// checkout.forge.get_check_details.* shipped in v0.2.0-beta.1. Stop serving
// and consuming it after 2027-01-17 once client and daemon floors are >= v0.2.0.
export const CheckoutGithubGetCheckDetailsResponseSchema = z.object({
  type: z.literal("checkout.github.get_check_details.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    details: CheckoutCheckDetailsSchema.nullable().optional().default(null),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutPrStatusResponseSchema = z.object({
  type: z.literal("checkout.pr.status.response"),
  payload: CheckoutPrStatusPayloadSchema,
});

const PullRequestTimelineKnownErrorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("not_found"),
    message: z.string().optional().default(""),
  }),
  z.object({
    kind: z.literal("forbidden"),
    message: z.string().optional().default(""),
  }),
  z.object({
    kind: z.literal("unknown"),
    message: z.string().optional().default(""),
  }),
]);

const PullRequestTimelineErrorSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { kind: "unknown", message: "" };
  }
  const error = value as Record<string, unknown>;
  if (error.kind === "not_found" || error.kind === "forbidden" || error.kind === "unknown") {
    return error;
  }
  return { ...error, kind: "unknown" };
}, PullRequestTimelineKnownErrorSchema);

const PullRequestTimelineReviewItemSchema = z.object({
  id: z.string().optional().default(""),
  kind: z.literal("review"),
  author: z.string().optional().default("unknown"),
  authorUrl: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
  body: z.string().optional().default(""),
  createdAt: z.number().optional().default(0),
  url: z.string().optional().default(""),
  reviewState: z
    .enum(["approved", "changes_requested", "commented"])
    .optional()
    .default("commented"),
});

const PullRequestTimelineCommentItemSchema = z.object({
  id: z.string().optional().default(""),
  kind: z.literal("comment"),
  author: z.string().optional().default("unknown"),
  authorUrl: z.string().nullable().optional(),
  avatarUrl: z.string().nullable().optional(),
  body: z.string().optional().default(""),
  createdAt: z.number().optional().default(0),
  url: z.string().optional().default(""),
  // GitHub review id this inline comment belongs to; lets clients nest review
  // threads under their parent review. Absent on issue comments and on
  // timelines from daemons that predate the field.
  reviewId: z.string().optional(),
  // Forge-neutral discussion/thread id this comment belongs to, independent of a
  // file position. GitLab maps its discussion id here so general (non-file)
  // reply chains group into one thread; file-position threads also carry it.
  // Absent on standalone comments and on timelines from daemons that predate it.
  threadId: z.string().optional(),
  // Forge-neutral resolution state for a thread that has no file position, e.g. a
  // GitLab general (non-file) discussion that is resolvable. File-position threads
  // carry their resolution under `location.isResolved` instead. Absent on ordinary
  // comments, on forges that expose no thread resolution, and on older timelines.
  threadIsResolved: z.boolean().optional(),
  location: z
    .object({
      path: z.string(),
      line: z.number().optional(),
      startLine: z.number().optional(),
      threadId: z.string().optional(),
      isResolved: z.boolean().optional(),
      isOutdated: z.boolean().optional(),
    })
    .optional(),
});

export const PullRequestTimelineItemSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    const item = value as Record<string, unknown>;
    if (item.kind === "review" || item.kind === "comment") {
      return item;
    }
    return { ...item, kind: "comment" };
  },
  z.discriminatedUnion("kind", [
    PullRequestTimelineReviewItemSchema,
    PullRequestTimelineCommentItemSchema,
  ]),
);

export const CheckoutGithubBrowseResponseSchema = z.object({
  type: z.literal("checkout.github.browse.response"),
  payload: z.object({
    cachedAt: z.number().optional(),
    requestId: z.string(),
    data: z.unknown(),
    error: CheckoutErrorSchema.nullable(),
  }),
});
export const CheckoutGithubChangeResponseSchema = z.object({
  type: z.literal("checkout.github.change.response"),
  payload: z.object({
    requestId: z.string(),
    data: z.unknown(),
    error: CheckoutErrorSchema.nullable(),
  }),
});
export const GithubAccountResponseSchema = z.object({
  type: z.literal("github.account.response"),
  payload: z.object({
    requestId: z.string(),
    data: z.unknown(),
    error: CheckoutErrorSchema.nullable(),
  }),
});
export const WorkspacePrFollowSetResponseSchema = z.object({
  type: z.literal("workspace.pr_follow.set.response"),
  payload: z.object({ requestId: z.string(), accepted: z.boolean() }),
});
export const CheckoutPrDiffResponseSchema = z.object({
  type: z.literal("checkout.pr.diff.response"),
  payload: CheckoutDiffGetResponseSchema.shape.payload.extend({
    source: z.string().optional(),
  }),
});
export const CheckoutPrRerunResponseSchema = CheckoutPrMergeResponseSchema.extend({
  type: z.literal("checkout.pr.rerun.response"),
});

const MergeMethod = z.enum(["MERGE", "REBASE", "SQUASH"]);
const ReviewSummarySchema = z.object({
  events: z
    .array(
      z.object({
        id: z.string(),
        kind: z.string(),
        at: z.string(),
        actor: z.string().nullish(),
        text: z.string(),
        url: z.string().nullish(),
        color: z.string().nullish(),
      }),
    )
    .optional()
    .catch(undefined),
  earlierEvents: z.boolean().optional(),
  createdAt: z.string().nullish(),
  commitCount: z.number().int().nonnegative().nullish(),
  headOwner: z.string().nullish(),
  baseOwner: z.string().nullish(),
  authorAssociation: z.string().nullish(),
  associations: z.record(z.string(), z.string()).optional(),
  quota: z.object({ remaining: z.number(), limit: z.number() }).optional(),
  merge: z
    .object({
      allowed: z.array(MergeMethod),
      preferred: MergeMethod.nullish(),
      state: z.string(),
      write: z.boolean(),
      canReady: z.boolean(),
      canUpdate: z.boolean(),
      canReopen: z.boolean(),
      canDelete: z.boolean(),
      canEnableAuto: z.boolean(),
      canDisableAuto: z.boolean(),
      autoBy: z.string().nullish(),
      autoMethod: MergeMethod.nullish(),
      by: z.string().nullish(),
      at: z.string().nullish(),
      oid: z.string().nullish(),
      squashTitle: z.string().nullish(),
      squashBody: z.string().nullish(),
      mergeTitle: z.string().nullish(),
      mergeBody: z.string().nullish(),
    })
    .optional()
    .catch(undefined),
  viewed: z.array(z.string()).optional(),
  url: z.string(),
  headSha: z.string(),
  baseSha: z.string(),
  body: z.string().nullable(),
  author: z.string().nullable(),
  updatedAt: z.string(),
  additions: z.number(),
  deletions: z.number(),
  changedFiles: z.number(),
  reviewers: z.record(z.string(), z.string()),
  assignees: z.array(z.string()),
  labels: z.array(z.object({ name: z.string(), color: z.string() })),
  issues: z.array(z.object({ number: z.number(), title: z.string(), url: z.string() })),
  bots: z.array(z.string()),
  threads: z.record(
    z.string(),
    z.object({ side: z.enum(["LEFT", "RIGHT"]).nullish(), patch: z.string() }),
  ),
});

export const PullRequestTimelineResponseSchema = z.object({
  type: z.literal("checkout.pr.timeline.response"),
  payload: z
    .object({
      cwd: z.string().optional().default(""),
      prNumber: z.number().nullable().optional().default(null),
      cachedAt: z.number().optional(),
      summary: ReviewSummarySchema.optional().catch(undefined),
      items: z.array(PullRequestTimelineItemSchema).optional().default([]),
      truncated: z.boolean().optional().default(false),
      error: PullRequestTimelineErrorSchema.nullable().optional().default(null),
      requestId: z.string().optional().default(""),
      githubFeaturesEnabled: z.boolean().optional().default(true),
      // COMPAT(forgeAuthState): added in v0.2.0-beta.1. Remove the legacy
      // githubFeaturesEnabled normalization after 2027-01-17 once the supported
      // daemon floor is >= v0.2.0.
      authState: ForgeAuthStateSchema,
    })
    .optional()
    .prefault({}),
});

export const CheckoutSwitchBranchResponseSchema = z.object({
  type: z.literal("checkout.branch.switch.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    branch: z.string(),
    source: z.enum(["local", "remote"]).optional(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CheckoutRenameBranchResponseSchema = z.object({
  type: z.literal("checkout.rename_branch.response"),
  payload: z.object({
    requestId: z.string(),
    success: z.boolean(),
    cwd: z.string(),
    currentBranch: z.string().nullable(),
    error: CheckoutErrorSchema.nullable(),
  }),
});

const StashEntrySchema = z.object({
  index: z.number().int().min(0),
  message: z.string(),
  branch: z.string().nullable(),
  isPaseo: z.boolean(),
});

export const StashSaveResponseSchema = z.object({
  type: z.literal("checkout.stash.save.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const StashPopResponseSchema = z.object({
  type: z.literal("checkout.stash.pop.response"),
  payload: z.object({
    cwd: z.string(),
    success: z.boolean(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const StashListResponseSchema = z.object({
  type: z.literal("checkout.stash.list.response"),
  payload: z.object({
    cwd: z.string(),
    entries: z.array(StashEntrySchema),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const ValidateBranchResponseSchema = z.object({
  type: z.literal("checkout.branch.validate.response"),
  payload: z.object({
    exists: z.boolean(),
    resolvedRef: z.string().nullable(),
    isRemote: z.boolean(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const BranchSuggestionsResponseSchema = z.object({
  type: z.literal("checkout.branch.suggestions.response"),
  payload: z.object({
    branches: z.array(z.string()),
    branchDetails: z
      .array(
        z.object({
          name: z.string(),
          committerDate: z.number(),
          hasLocal: z.boolean().optional(),
          hasRemote: z.boolean().optional(),
          localAhead: z.number().int().nonnegative().optional(),
          localBehind: z.number().int().nonnegative().optional(),
        }),
      )
      .optional(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

const ForgeSearchResponsePayloadSchema = z.object({
  items: z.array(z.unknown()),
  authState: z.unknown().optional(),
  error: z.string().nullable(),
  requestId: z.string(),
});

const GitHubSearchResponsePayloadSchema = z.object({
  items: z.array(z.unknown()),
  featuresEnabled: z.boolean().optional(),
  authState: z.unknown().optional(),
  githubFeaturesEnabled: z.boolean().optional(),
  error: z.string().nullable(),
  requestId: z.string(),
});

export const ForgeSearchResponseSchema = z.object({
  type: z.literal("forge.search.response"),
  payload: ForgeSearchResponsePayloadSchema,
});

// COMPAT(githubSearchRpc): legacy RPC retained when forge.search.* shipped in
// v0.2.0-beta.1. Stop serving and consuming it after 2027-01-17 once client
// and daemon floors are >= v0.2.0.
export const GitHubSearchResponseSchema = z.object({
  type: z.literal("github.search.response"),
  payload: GitHubSearchResponsePayloadSchema,
});

export const DirectorySuggestionsResponseSchema = z.object({
  type: z.literal("directory.suggestions.response"),
  payload: z.object({
    directories: z.array(z.string()),
    entries: z
      .array(
        z.object({
          path: z.string(),
          kind: z.enum(["file", "directory"]),
        }),
      )
      .optional()
      .default([]),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

const PaseoWorktreeSchema = z.object({
  worktreePath: z.string(),
  createdAt: z.string(),
  branchName: z.string().nullable().optional(),
  head: z.string().nullable().optional(),
});

export const PaseoWorktreeListResponseSchema = z.object({
  type: z.literal("workspace.worktree.list.response"),
  payload: z.object({
    worktrees: z.array(PaseoWorktreeSchema),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const PaseoWorktreeArchiveResponseSchema = z.object({
  type: z.literal("workspace.worktree.archive.response"),
  payload: z.object({
    success: z.boolean(),
    removedAgents: z.array(z.string()).optional(),
    error: CheckoutErrorSchema.nullable(),
    requestId: z.string(),
  }),
});

export const CreatePaseoWorktreeResponseSchema = z.object({
  type: z.literal("workspace.worktree.create.response"),
  payload: z.object({
    workspace: WorkspaceDescriptorPayloadSchema.nullable(),
    error: z.string().nullable(),
    errorCode: z.string().optional(),
    setupTerminalId: z.string().nullable(),
    setupSkippedReason: z.string().optional(),
    requestId: z.string(),
  }),
});

export const FileExplorerResponseSchema = z.object({
  type: z.literal("fs.explorer.response"),
  payload: z.object({
    cwd: z.string(),
    path: z.string(),
    mode: z.enum(["list", "file"]),
    directory: FileExplorerDirectorySchema.nullable(),
    file: FileExplorerFileSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileSubscribeResponseSchema = z.object({
  type: z.literal("fs.file.subscribe.response"),
  payload: z.object({
    subscriptionId: z.string(),
    initial: FileVersionSchema,
    requestId: z.string(),
  }),
});

export const FileUnsubscribeResponseSchema = z.object({
  type: z.literal("fs.file.unsubscribe.response"),
  payload: z.object({
    subscriptionId: z.string(),
    requestId: z.string(),
  }),
});

export const FileWriteResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("written"),
    modifiedAt: z.string(),
    size: z.number(),
    revision: z.string().optional(),
  }),
  z.object({ status: z.literal("conflict"), version: FileVersionSchema }),
  z.object({ status: z.literal("error"), error: z.string() }),
]);

export const FileWriteResponseSchema = z.object({
  type: z.literal("fs.file.write.response"),
  payload: z.object({
    result: FileWriteResultSchema,
    requestId: z.string(),
  }),
});

export const FileEntryCreateResponseSchema = z.object({
  type: z.literal("fs.entry.create.response"),
  payload: z.object({
    cwd: z.string(),
    parentPath: z.string(),
    path: z.string().nullable(),
    success: z.boolean(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileEntryRenameResponseSchema = z.object({
  type: z.literal("fs.entry.rename.response"),
  payload: z.object({
    cwd: z.string(),
    path: z.string(),
    renamedPath: z.string().nullable(),
    success: z.boolean(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileEntryDuplicateResponseSchema = z.object({
  type: z.literal("fs.entry.duplicate.response"),
  payload: z.object({
    cwd: z.string(),
    path: z.string(),
    duplicatedPath: z.string().nullable(),
    success: z.boolean(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileEntryDeleteResponseSchema = z.object({
  type: z.literal("fs.entry.delete.response"),
  payload: z.object({
    cwd: z.string(),
    path: z.string(),
    success: z.boolean(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileUpdateSchema = z.object({
  type: z.literal("fs.file.update"),
  payload: z.object({
    subscriptionId: z.string(),
    version: FileVersionSchema,
  }),
});

const ProjectIconSchema = z.object({
  data: z.string(),
  mimeType: z.string(),
});

export const ProjectIconGetResponseSchema = z.object({
  type: z.literal("project.icon.get.response"),
  payload: z.object({
    projectId: z.string(),
    icon: ProjectIconSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const ProjectIconResponseSchema = ProjectIconGetResponseSchema;

export const FileDownloadTokenResponseSchema = z.object({
  type: z.literal("fs.file.download_token.response"),
  payload: z.object({
    cwd: z.string(),
    path: z.string(),
    token: z.string().nullable(),
    fileName: z.string().nullable(),
    mimeType: z.string().nullable(),
    size: z.number().nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const FileUploadResponseSchema = z.object({
  type: z.literal("file.upload.response"),
  payload: z.object({
    requestId: z.string(),
    file: UploadedFileAttachmentSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ListProviderModelsResponseMessageSchema = z.object({
  type: z.literal("provider.models.list.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    models: z.array(AgentModelDefinitionSchema).optional(),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

export const ListProviderModesResponseMessageSchema = z.object({
  type: z.literal("provider.modes.list.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    modes: z.array(AgentModeSchema).optional(),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

export const ListProviderFeaturesResponseMessageSchema = z.object({
  type: z.literal("provider.features.list.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    computerUseAvailable: z.boolean().optional(),
    features: z.array(AgentFeatureSchema).optional(),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

const ProviderAvailabilitySchema = z.object({
  provider: AgentProviderSchema,
  available: z.boolean(),
  error: z.string().nullable().optional(),
});

export const ListAvailableProvidersResponseSchema = z.object({
  type: z.literal("provider.available.list.response"),
  payload: z.object({
    providers: z.array(ProviderAvailabilitySchema),
    error: z.string().nullable().optional(),
    fetchedAt: z.string(),
    requestId: z.string(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const GetProvidersSnapshotResponseMessageSchema = z.object({
  type: z.literal("provider.snapshot.get.response"),
  payload: z.object({
    cwd: z.string().optional(),
    generation: z.string().optional(),
    revision: z.number().int().nonnegative().optional(),
    refreshing: z.array(AgentProviderSchema).optional(),
    entries: z.array(ProviderSnapshotEntrySchema),
    compactSnapshot: CompactProviderSnapshotSchema.optional(),
    snapshotHash: z.string().optional(),
    fetchedAt: z.record(z.string(), z.string()).optional(),
    notModified: z.boolean().optional(),
    generatedAt: z.string(),
    requestId: z.string(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const ProvidersSnapshotUpdateMessageSchema = z.object({
  type: z.literal("provider.snapshot.update"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    cwd: z.string().optional(),
    generation: z.string().optional(),
    revision: z.number().int().nonnegative().optional(),
    refreshing: z.array(AgentProviderSchema).optional(),
    entries: z.array(ProviderSnapshotEntrySchema),
    compactSnapshot: CompactProviderSnapshotSchema.optional(),
    snapshotHash: z.string().optional(),
    fetchedAt: z.record(z.string(), z.string()).optional(),
    generatedAt: z.string(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const RefreshProvidersSnapshotResponseMessageSchema = z.object({
  type: z.literal("provider.snapshot.refresh.response"),
  payload: z.object({
    requestId: z.string(),
    acknowledged: z.boolean(),
    generation: z.string().optional(),
    revision: z.number().int().nonnegative().optional(),
  }),
});

// COMPAT(providersSnapshot): added in v0.1.48, remove gating when all clients use snapshot
export const ProviderConnectionResponseMessageSchema = z.object({
  type: z.literal("provider.connection.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    requestId: z.string(),
    connections: z.array(
      ModelConnectionSchema.extend({
        id: z.string(),
        manual: z.boolean().optional(),
        // The first model remains available to single-model clients.
        model: z.string(),
        models: z.array(z.string()).optional(),
      }),
    ),
  }),
});

export type ProviderConnectionResponseMessage = z.infer<
  typeof ProviderConnectionResponseMessageSchema
>;

export const ProviderDiagnosticResponseMessageSchema = z.object({
  type: z.literal("provider.diagnostic.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    diagnostic: z.string(),
    requestId: z.string(),
  }),
});

export const ProviderPresetsDescribeResponseMessageSchema = z.object({
  type: z.literal("provider.presets.describe.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    descriptor: ProviderPresetDescriptorSchema,
    requestId: z.string(),
  }),
});

export const ProviderPresetsListResponseMessageSchema = z.object({
  type: z.literal("provider.presets.list.response"),
  payload: z.object({
    provider: AgentProviderSchema,
    presets: z.array(ProviderPresetEntrySchema),
    error: z.string().nullable().optional(),
    requestId: z.string(),
  }),
});

const ProviderPresetsMutationPayloadSchema = z.object({
  provider: AgentProviderSchema,
  saved: z.string().nullable().optional(),
  deleted: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  requestId: z.string(),
});

export const ProviderPresetsSaveResponseMessageSchema = z.object({
  type: z.literal("provider.presets.save.response"),
  payload: ProviderPresetsMutationPayloadSchema,
});

export const ProviderPresetsDeleteResponseMessageSchema = z.object({
  type: z.literal("provider.presets.delete.response"),
  payload: ProviderPresetsMutationPayloadSchema,
});

export const ProviderUsageToneSchema = z.enum(["default", "ok", "warning", "danger"]);
export const ProviderUsageStatusSchema = z.enum(["available", "unavailable", "error"]);

export const ProviderUsageWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  summary: z.boolean().optional(),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
  runsOutAt: z.string().nullable().optional(),
  shortfallPct: z.number().nullable().optional(),
  tone: ProviderUsageToneSchema.optional(),
});

export const ProviderUsageBalanceSchema = z.object({
  id: z.string(),
  label: z.string(),
  used: z.number().nullable().optional(),
  remaining: z.number().nullable().optional(),
  limit: z.number().nullable().optional(),
  unit: z.enum(["usd", "cny", "credits", "requests", "tokens"]),
  resetsAt: z.string().nullable().optional(),
  tone: ProviderUsageToneSchema.optional(),
});

export const ProviderUsageDetailSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.string(),
  tone: ProviderUsageToneSchema.optional(),
});

export const UsageProblemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("expired"),
    expiresAt: z.iso.datetime(),
    refreshedBy: z.string().optional(),
  }),
  z.object({
    kind: z.literal("rejected"),
    status: z.number().int(),
    refreshedBy: z.string().optional(),
  }),
  z.object({ kind: z.literal("no_quota"), detail: z.string() }),
]);
const AvailableUsageReportSchema = z.object({
  status: z.literal("available"),
  planLabel: z.string().optional(),
  windows: z.array(ProviderUsageWindowSchema),
  balances: z.array(ProviderUsageBalanceSchema).optional(),
  details: z.array(ProviderUsageDetailSchema).optional(),
});
const UsageSuccessfulSnapshotSchema = z.object({
  fetchedAt: z.string(),
  report: AvailableUsageReportSchema,
});
export const ProviderUsageSchema = z.object({
  successfulAt: z.string().optional(),
  lastSuccessful: UsageSuccessfulSnapshotSchema.optional(),
  accountLabel: z.string().optional(),
  problem: UsageProblemSchema.optional(),
  providerId: z.string(),
  displayName: z.string(),
  status: ProviderUsageStatusSchema,
  planLabel: z.string().nullable(),
  sourceLabel: z.string().nullable().optional(),
  fetchedAt: z.string().nullable().optional(),
  nextRefreshAt: z.string().nullable().optional(),
  windows: z.array(ProviderUsageWindowSchema),
  balances: z.array(ProviderUsageBalanceSchema).optional(),
  details: z.array(ProviderUsageDetailSchema).optional(),
  error: z.string().nullable().optional(),
});

export const UsageReportSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("available"),
    planLabel: z.string().optional(),
    windows: z.array(ProviderUsageWindowSchema),
    balances: z.array(ProviderUsageBalanceSchema).optional(),
    details: z.array(ProviderUsageDetailSchema).optional(),
  }),
  z.object({ status: z.literal("unavailable"), problem: UsageProblemSchema }),
  z.object({ status: z.literal("error"), error: z.string() }),
]);
export const UsageReportEntrySchema = z.object({
  successfulAt: z.string().optional(),
  lastSuccessful: UsageSuccessfulSnapshotSchema.optional(),
  id: z.string(),
  account: z.object({ label: z.string().optional() }),
  fetchedAt: z.string(),
  sourceId: z.string(),
  sourceLabel: z.string(),
  icon: z.string().optional(),
  report: UsageReportSchema,
  loginErrors: z
    .array(
      z.object({
        harness: z.string(),
        report: z.discriminatedUnion("status", [
          z.object({
            status: z.literal("unavailable"),
            problem: UsageProblemSchema,
          }),
          z.object({ status: z.literal("error"), error: z.string() }),
        ]),
      }),
    )
    .optional(),
});

export const ProviderUsageListResponseMessageSchema = z.object({
  type: z.literal("provider.usage.list.response"),
  payload: z.object({
    requestId: z.string(),
    fetchedAt: z.string(),
    providers: z.array(ProviderUsageSchema),
  }),
});

// Native quota percentages are separate from the local token ledger. Unknown absolute totals,
// account health and model-to-pool mappings remain explicit through protocol validation.
const ProviderQuotaHealthSchema = z.enum(["available", "limited", "unknown"]);
export const ProviderQuotaWindowSchema = z.object({
  id: z.string().nullable(),
  label: z.string().nullable(),
  unit: z.enum(["percent", "unknown"]),
  total: z.literal(100).nullable(),
  absoluteTotal: z.null(),
  remaining: z.number().min(0).max(100).nullable(),
  resetsAt: z.string().nullable(),
  consumptionRate: z.object({
    perHour: z.number().nonnegative().nullable(),
    unit: z.literal("percentage_points"),
    sampledFrom: z.string().nullable(),
    sampledTo: z.string().nullable(),
  }),
});

export const ProviderQuotaPoolSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
  modelIds: z.array(z.string()),
  mappingSource: z.string().nullable(),
  health: ProviderQuotaHealthSchema,
  windows: z.array(ProviderQuotaWindowSchema),
});

export const ProviderUsageGetResultSchema = z.object({
  provider: z.string(),
  model: z.string().nullable(),
  cwd: z.string(),
  scope: z.enum(["workspace", "live_agent"]),
  mapping: z.object({
    status: z.enum(["known", "unknown"]),
    poolIds: z.array(z.string()),
    source: z.string().nullable(),
  }),
  health: z.object({
    status: z.enum(["available", "limited", "error", "unknown"]),
    reason: z.string().nullable(),
  }),
  fetchedAt: z.string().nullable(),
  freshness: z.object({
    status: z.enum(["fresh", "stale", "unknown"]),
    ageSeconds: z.number().int().nonnegative().nullable(),
    nextRefreshAt: z.string().nullable(),
  }),
  pools: z.array(ProviderQuotaPoolSchema),
  unmappedWindows: z.array(ProviderQuotaWindowSchema),
});

export const ProviderUsageGetResponseMessageSchema = z.object({
  type: z.literal("provider.usage.get.response"),
  payload: ProviderUsageGetResultSchema.extend({ requestId: z.string() }),
});

// Only grouped dimensions are present. `source` and `outcome` stay open strings so a newer host
// can add values without failing older clients.
export const UsageLedgerKeySchema = z.object({
  provider: z.string().optional(),
  model: z.string().optional(),
  source: z.string().optional(),
  outcome: z.string().optional(),
  day: z.string().optional(),
});

export const UsageLedgerRowSchema = z.object({
  key: UsageLedgerKeySchema,
  calls: z.number().int().nonnegative(),
  failedCalls: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  reportedCostUsd: z.number().nonnegative(),
  costReportedRequests: z.number().int().nonnegative(),
  lowerBoundCalls: z.number().int().nonnegative(),
  missingCalls: z.number().int().nonnegative(),
});

// `since` is when this host's ledger started (Unix ms); no earlier history exists.
export const ProviderUsageLedgerResponseMessageSchema = z.object({
  type: z.literal("provider.usage.ledger.response"),
  payload: z.object({
    requestId: z.string(),
    rows: z.array(UsageLedgerRowSchema),
    since: z.number().int(),
  }),
});

const statisticCount = z.number().int().nonnegative();

export const AgentStatisticsResponseMessageSchema = z.object({
  type: z.literal("agent.statistics.get.response"),
  payload: z.object({
    requestId: z.string(),
    turnId: z.string().nullable(),
    turnRequests: statisticCount.nullable(),
    turnOutputTokens: statisticCount.nullable(),
    running: z.boolean(),
    calls: statisticCount,
    partial: z.boolean(),
    requests: statisticCount.nullable(),
    inputTokens: statisticCount.nullable(),
    cacheReadTokens: statisticCount.nullable(),
    cacheWriteTokens: statisticCount.nullable(),
    cacheWrite1hTokens: statisticCount.nullable(),
    childTokens: statisticCount.nullable(),
    childPartial: z.boolean().optional(),
    outputTokens: statisticCount.nullable(),
    reasoningTokens: statisticCount.nullable(),
    reportedCostUsd: z.number().nonnegative().nullable(),
    durationMs: statisticCount.nullable(),
    firstTextMs: statisticCount.nullable(),
    firstTokenMs: statisticCount.nullable(),
    requestDurationMs: statisticCount.nullable(),
    generation: z
      .object({
        tokens: z.number().int().positive(),
        elapsedMs: z.number().int().positive(),
        contentOnly: z.boolean(),
        requests: z.number().int().positive(),
      })
      .nullable(),
  }),
});
export type AgentStatistics = z.infer<typeof AgentStatisticsResponseMessageSchema>["payload"];

const AgentSlashCommandSchema = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string(),
  kind: z.enum(["command", "skill"]).optional().catch("command"),
  source: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  menuVisible: z.boolean().optional(),
  menuAliases: z.array(z.string()).optional(),
});

export const ListCommandsResponseSchema = z.object({
  type: z.literal("agent.commands.list.response"),
  payload: z.object({
    agentId: z.string(),
    commands: z.array(AgentSlashCommandSchema),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const ListCommandsV2ResponseSchema = z.object({
  type: z.literal("agent.commands.list.v2.response"),
  payload: ListCommandsResponseSchema.shape.payload.extend({
    ownershipApplicable: z.boolean(),
    ownershipComplete: z.boolean(),
  }),
});

// ============================================================================
// Terminal Outbound Messages
// ============================================================================

const TerminalInfoSchema = z.object({
  createdBy: z.object({ userId: z.uuid(), shareId: z.uuid() }).optional(),
  id: z.string(),
  name: z.string(),
  cwd: z.string(),
  workspaceId: z.string().optional(),
  title: z.string().optional(),
  activity: TerminalActivitySchema.nullable().optional(),
});

export const TerminalCellSchema = z.object({
  char: z.string(),
  fg: z.number().optional(),
  bg: z.number().optional(),
  fgMode: z.number().optional(),
  bgMode: z.number().optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  dim: z.boolean().optional(),
  inverse: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
});

export const TerminalCursorStyleSchema = z.enum(["block", "underline", "bar"]);

export const TerminalCursorSchema = z.object({
  row: z.number(),
  col: z.number(),
  hidden: z.boolean().optional(),
  style: TerminalCursorStyleSchema.optional(),
  blink: z.boolean().optional(),
});

export const TerminalStateSchema = z.object({
  rows: z.number(),
  cols: z.number(),
  grid: z.array(z.array(TerminalCellSchema)),
  scrollback: z.array(z.array(TerminalCellSchema)),
  cursor: TerminalCursorSchema,
  title: z.string().optional(),
  // Per-row soft-wrap flags aligned 1:1 with `grid` / `scrollback`. `true` means
  // the row continued onto the next row (xterm's GRID_LINE_WRAPPED equivalent),
  // so the client can re-wrap the logical line on resize instead of freezing it
  // at the snapshot width. Optional: only sent to clients that advertise the
  // `terminalReflowableSnapshot` capability, so old daemons/clients are unaffected.
  gridWrapped: z.array(z.boolean()).optional(),
  scrollbackWrapped: z.array(z.boolean()).optional(),
});

export const ListTerminalsResponseSchema = z.object({
  type: z.literal("terminal.list.response"),
  payload: z.object({
    cwd: z.string().optional(),
    terminals: z.array(TerminalInfoSchema.partial({ cwd: true })),
    requestId: z.string(),
  }),
});

export const TerminalsChangedSchema = z.object({
  type: z.literal("terminal.list.changed"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    requestId: z.string().optional(),
    workspaceId: z.string().optional(),
    cwd: z.string(),
    terminals: z.array(TerminalInfoSchema.omit({ cwd: true })),
  }),
});

export const CreateTerminalResponseSchema = z.object({
  type: z.literal("terminal.create.response"),
  payload: z.object({
    terminal: TerminalInfoSchema.nullable(),
    error: z.string().nullable(),
    requestId: z.string(),
  }),
});

export const RenameTerminalResponseSchema = z.object({
  type: z.literal("terminal.rename.response"),
  payload: z.object({
    requestId: z.string(),
    success: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const SubscribeTerminalResponseSchema = z.object({
  type: z.literal("terminal.subscribe.response"),
  payload: z.union([
    z.object({
      terminalId: z.string(),
      slot: z.number().int().min(0).max(255),
      subscriptionId: z.string().optional(),
      error: z.null(),
      requestId: z.string(),
    }),
    z.object({
      terminalId: z.string(),
      error: z.string(),
      requestId: z.string(),
    }),
  ]),
});

export const KillTerminalResponseSchema = z.object({
  type: z.literal("terminal.kill.response"),
  payload: z.object({
    terminalId: z.string(),
    success: z.boolean(),
    requestId: z.string(),
  }),
});

export const CaptureTerminalResponseSchema = z.object({
  type: z.literal("terminal.capture.response"),
  payload: z.object({
    terminalId: z.string(),
    lines: z.array(z.string()),
    totalLines: z.number().int().nonnegative(),
    requestId: z.string(),
  }),
});

export const TerminalStreamExitSchema = z.object({
  type: z.literal("terminal.stream.exit"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    terminalId: z.string(),
    // Observation failure; the underlying terminal process may still be running.
    error: z.string().optional(),
  }),
});

export const TerminalAttentionRequiredSchema = z.object({
  type: z.literal("terminal.attention.required"),
  payload: z.object({
    subscriptionId: z.string().optional(),
    serverId: z.string().optional(),
    terminalId: z.string(),
    cwd: z.string(),
    workspaceId: z.string().optional(),
    reason: z.enum(["finished", "needs_input"]),
    title: z.string(),
    body: z.string(),
    shouldNotify: z.boolean(),
  }),
});

export const DaemonUpdateResponseSchema = z.object({
  type: z.literal("daemon.update.response"),
  payload: z.object({
    requestId: z.string(),
    success: z.boolean(),
    error: z.string().nullable(),
    previousVersion: z.string().nullable(),
    newVersion: z.string().nullable(),
  }),
});

export type DaemonUpdateResponse = z.infer<typeof DaemonUpdateResponseSchema>;

export const DaemonUpdateProgressMessageSchema = z.object({
  type: z.literal("daemon.update.progress"),
  payload: z.object({
    requestId: z.string(),
    phase: z.enum(["starting", "downloading", "installing", "complete"]),
  }),
});

export const AgentTimelineAppendResponseSchema = z.object({
  type: z.literal("agent.timeline.append.response"),
  payload: z.object({
    requestId: z.string(),
    seq: z.number().int().nonnegative(),
    epoch: z.string(),
  }),
});

function agentSkillsStatusResponse<const Type extends string>(type: Type) {
  return z.object({
    type: z.literal(type),
    payload: AgentSkillsStatusSchema.extend({ requestId: z.string() }),
  });
}

export const AgentSkillsGetStatusResponseSchema = agentSkillsStatusResponse(
  "agent.skills.get_status.response",
);
export const AgentSkillsReconcileResponseSchema = agentSkillsStatusResponse(
  "agent.skills.reconcile.response",
);
export const AgentSkillsUninstallResponseSchema = agentSkillsStatusResponse(
  "agent.skills.uninstall.response",
);
export const AgentSkillsSaveSelectionResponseSchema = z.object({
  type: z.literal("agent.skills.save_selection.response"),
  payload: AgentSkillsSaveResultSchema.extend({ requestId: z.string() }),
});
export const AgentSkillsImportLegacySelectionResponseSchema = z.object({
  type: z.literal("agent.skills.import_legacy_selection.response"),
  payload: z.object({
    requestId: z.string(),
    imported: z.boolean(),
    selection: AgentSkillSelectionSchema,
  }),
});

export const SessionOutboundMessageSchema = z.discriminatedUnion("type", [
  BrowserHostRegisterResponseSchema,
  SubscriptionReleaseResponseSchema,
  SessionEventsSetSubscriptionResponseSchema,
  BrowserAutomationExecuteRequestSchema,
  AgentTimelineAppendResponseSchema,
  AgentSkillsGetStatusResponseSchema,
  AgentSkillsReconcileResponseSchema,
  AgentSkillsUninstallResponseSchema,
  AgentSkillsSaveSelectionResponseSchema,
  AgentSkillsImportLegacySelectionResponseSchema,
  ActivityLogMessageSchema,
  AssistantChunkMessageSchema,
  AudioOutputMessageSchema,
  TranscriptionResultMessageSchema,
  VoiceInputStateMessageSchema,
  VoiceSessionClosedMessageSchema,
  VoiceErrorMessageSchema,
  DictationStreamAckMessageSchema,
  DictationStreamFinishAcceptedMessageSchema,
  DictationStreamPartialMessageSchema,
  DictationStreamFinalMessageSchema,
  DictationStreamErrorMessageSchema,
  StatusMessageSchema,
  PongMessageSchema,
  PushUnregisterResponseSchema,
  RpcErrorMessageSchema,
  ArtifactMessageSchema,
  AgentUpdateMessageSchema,
  WorkspaceUpdateMessageSchema,
  WorkspaceLabelListResponseSchema,
  WorkspaceLabelUpdateSchema,
  WorkspaceLabelAssignmentSetResponseSchema,
  WorkspaceLabelUpdateResponseSchema,
  WorkspaceLabelDeleteResponseSchema,
  WorkspaceLabelDeleteInspectResponseSchema,
  ProjectUpdateMessageSchema,
  ProjectListResponseMessageSchema,
  TaskSubmitResponseSchema,
  TaskListResponseSchema,
  RulesListResponseSchema,
  RulesSetResponseSchema,
  ShareListResponseSchema,
  ShareGroupsListResponseSchema,
  ShareSetResponseSchema,
  ShareRemoveResponseSchema,
  ScriptStatusUpdateMessageSchema,
  WorkspaceSetupProgressMessageSchema,
  WorkspaceSetupStatusMessageSchema,
  WorkspaceSetupSummaryResponseSchema,
  WorkspaceSetupSubscribeResponseSchema,
  WorkspaceSetupStatusResponseMessageSchema,
  WorkspaceSetupRunResponseMessageSchema,
  AgentStreamMessageSchema,
  AgentStatusMessageSchema,
  FetchAgentsResponseMessageSchema,
  FetchAgentHistoryResponseMessageSchema,
  FetchRecentProviderSessionsResponseMessageSchema,
  FetchProviderSessionPreviewResponseMessageSchema,
  FetchWorkspacesResponseMessageSchema,
  WorkspaceGetResponseMessageSchema,
  ProjectAddResponseSchema,
  ProjectCreateDirectoryResponseSchema,
  OpenProjectResponseMessageSchema,
  WorkspaceGithubSearchRepositoriesResponseSchema,
  ProjectGithubCloneResponseSchema,
  ProjectGithubCloneProgressMessageSchema,
  WorkspaceScriptListResponseMessageSchema,
  WorkspaceScriptStartResponseMessageSchema,
  WorkspaceScriptStopResponseMessageSchema,
  LegacyListAvailableEditorsResponseMessageSchema,
  LegacyOpenInEditorResponseMessageSchema,
  ArchiveWorkspaceResponseMessageSchema,
  FetchAgentResponseMessageSchema,
  AgentTimelineExportResponseMessageSchema,
  AgentTimelineExportCancelResponseMessageSchema,
  FetchAgentTimelineResponseMessageSchema,
  AgentTimelineReplacementMessageSchema,
  AgentTimelineSearchResponseMessageSchema,
  AgentTimelineListPromptsResponseMessageSchema,
  SubagentListResponseMessageSchema,
  SubagentGuideResponseMessageSchema,
  SubagentStopResponseMessageSchema,
  ProviderSubagentListResponseMessageSchema,
  ProviderSubagentTimelineResponseMessageSchema,
  ProviderSubagentUpdateMessageSchema,
  SetAgentTimelineSubscriptionResponseMessageSchema,
  AgentAttentionRequiredMessageSchema,
  AgentForkContextResponseMessageSchema,
  AgentContextCompactResponseMessageSchema,
  CancelAgentResponseMessageSchema,
  ClearAgentAttentionResponseMessageSchema,
  WorkspaceCreateResponseSchema,
  AgentCreateResponseSchema,
  WorkspaceCreationUpdateSchema,
  AgentCreationUpdateSchema,
  CreationSubscribeResponseSchema,
  WorkspaceClearAttentionResponseSchema,
  WorkspaceMarkUnreadResponseSchema,
  SendAgentMessageResponseMessageSchema,
  UpdateAgentQueueResponseMessageSchema,
  SetVoiceModeResponseMessageSchema,
  HostStatsResponseSchema,
  WorkspaceNotepadGetResponseSchema,
  WorkspaceNotepadWriteResponseSchema,
  WorkspaceStorageGetResponseSchema,
  WorkspaceStorageScanResponseSchema,
  DaemonGetStatusResponseSchema,
  RelayStatusResponseSchema,
  PublicationStatusResponseSchema,
  PublicationAuthorizeResponseSchema,
  PublicationStopResponseSchema,
  DaemonConfigReloadResponseSchema,
  DiagnosticsResponseSchema,
  GetDaemonConfigResponseMessageSchema,
  SetDaemonConfigResponseMessageSchema,
  ReadProjectConfigResponseMessageSchema,
  WriteProjectConfigResponseMessageSchema,
  SetAgentModeResponseMessageSchema,
  SelectAgentModelPresetResponseSchema,
  AgentModelPresetContextResponseSchema,
  SetAgentModelResponseMessageSchema,
  SetAgentThinkingResponseMessageSchema,
  SetAgentFeatureResponseMessageSchema,
  AgentConfigApplyResponseMessageSchema,
  AgentDetachResponseMessageSchema,
  AgentRewindResponseMessageSchema,
  SideAskResponseMessageSchema,
  SideCancelResponseMessageSchema,
  SideHistoryResponseMessageSchema,
  SideTransferResponseMessageSchema,
  UpdateAgentResponseMessageSchema,
  ProjectRenameResponseSchema,
  ProjectIconSetResponseSchema,
  ProjectRemoveResponseSchema,
  WorkspaceTitleSetResponseSchema,
  WorkspacePinSetResponseSchema,
  WorkspaceRecoveryInspectResponseSchema,
  WorkspaceRecoveryRestoreResponseSchema,
  WaitForFinishResponseMessageSchema,
  AgentPermissionRequestMessageSchema,
  AgentPermissionResolvedMessageSchema,
  AgentDeletedMessageSchema,
  AgentArchivedMessageSchema,
  CloseItemsResponseSchema,
  CheckoutStatusResponseSchema,
  CheckoutStatusUpdateSchema,
  z.object({
    type: z.literal("checkout.github.changed"),
    payload: z.object({ url: z.string(), changes: z.number().int() }),
  }),
  CheckoutDiffGetResponseSchema,
  SubscribeCheckoutDiffResponseSchema,
  CheckoutDiffUpdateSchema,
  CheckoutCommitResponseSchema,
  CheckoutMergeResponseSchema,
  CheckoutMergeFromBaseResponseSchema,
  CheckoutResetWorkspaceResponseSchema,
  CheckoutPullResponseSchema,
  CheckoutSetBaseResponseSchema,
  CheckoutRebaseResponseSchema,
  CheckoutPushResponseSchema,
  CheckoutRefreshResponseSchema,
  CheckoutDiscardChangesResponseSchema,
  CheckoutPrCreateResponseSchema,
  CheckoutPrMergeResponseSchema,
  CheckoutPrUpdateResponseSchema,
  CheckoutForgeSetAutoMergeResponseSchema,
  CheckoutGithubSetAutoMergeResponseSchema,
  CheckoutCommitsListResponseSchema,
  CheckoutCommitFileDiffResponseSchema,
  CheckoutForgeGetCheckDetailsResponseSchema,
  CheckoutGithubGetCheckDetailsResponseSchema,
  CheckoutPrStatusResponseSchema,
  CheckoutGithubBrowseResponseSchema,
  CheckoutGithubChangeResponseSchema,
  GithubAccountResponseSchema,
  WorkspacePrFollowSetResponseSchema,
  CheckoutPrDiffResponseSchema,
  CheckoutPrRerunResponseSchema,
  PullRequestTimelineResponseSchema,
  CheckoutSwitchBranchResponseSchema,
  CheckoutRenameBranchResponseSchema,
  StashSaveResponseSchema,
  StashPopResponseSchema,
  StashListResponseSchema,
  ValidateBranchResponseSchema,
  BranchSuggestionsResponseSchema,
  ForgeSearchResponseSchema,
  GitHubSearchResponseSchema,
  DirectorySuggestionsResponseSchema,
  PaseoWorktreeListResponseSchema,
  PaseoWorktreeArchiveResponseSchema,
  CreatePaseoWorktreeResponseSchema,
  FileExplorerResponseSchema,
  FileSubscribeResponseSchema,
  FileUnsubscribeResponseSchema,
  FileWriteResponseSchema,
  FileEntryCreateResponseSchema,
  FileEntryRenameResponseSchema,
  FileEntryDuplicateResponseSchema,
  FileEntryDeleteResponseSchema,
  FileUpdateSchema,
  ProjectIconGetResponseSchema,
  FileDownloadTokenResponseSchema,
  FileUploadResponseSchema,
  ListProviderModelsResponseMessageSchema,
  ListProviderModesResponseMessageSchema,
  ListProviderFeaturesResponseMessageSchema,
  ListAvailableProvidersResponseSchema,
  GetProvidersSnapshotResponseMessageSchema,
  ProvidersSnapshotUpdateMessageSchema,
  RefreshProvidersSnapshotResponseMessageSchema,
  ProviderConnectionResponseMessageSchema,
  ProviderDiagnosticResponseMessageSchema,
  ProviderPresetsDescribeResponseMessageSchema,
  ProviderPresetsListResponseMessageSchema,
  ProviderPresetsSaveResponseMessageSchema,
  ProviderPresetsDeleteResponseMessageSchema,
  ProviderUsageListResponseMessageSchema,
  ProviderUsageGetResponseMessageSchema,
  AgentStatisticsResponseMessageSchema,
  ProviderUsageLedgerResponseMessageSchema,
  ListCommandsResponseSchema,
  ListCommandsV2ResponseSchema,
  ListTerminalsResponseSchema,
  TerminalsChangedSchema,
  CreateTerminalResponseSchema,
  RenameTerminalResponseSchema,
  SubscribeTerminalResponseSchema,
  KillTerminalResponseSchema,
  CaptureTerminalResponseSchema,
  TerminalStreamExitSchema,
  TerminalAttentionRequiredSchema,
  ...BOT_RESPONSE_SCHEMAS,
  ScheduleCreateResponseSchema,
  ScheduleListResponseSchema,
  ScheduleInspectResponseSchema,
  ScheduleLogsResponseSchema,
  SchedulePauseResponseSchema,
  ScheduleResumeResponseSchema,
  ScheduleDeleteResponseSchema,
  ScheduleRunOnceResponseSchema,
  ScheduleRunOnceStartResponseSchema,
  ScheduleUpdateResponseSchema,
  DaemonUpdateProgressMessageSchema,
  DaemonUpdateResponseSchema,
]);

export type SessionOutboundMessage = z.infer<typeof SessionOutboundMessageSchema>;

// Type exports for individual message types
export type StatusMessage = z.infer<typeof StatusMessageSchema>;
export type ServerCapabilityState = z.infer<typeof ServerCapabilityStateSchema>;
export type ServerCapabilities = z.infer<typeof ServerCapabilitiesSchema>;
export type ServerInfoStatusPayload = z.infer<typeof ServerInfoStatusPayloadSchema>;
export type WorkspaceSetupSnapshot = z.infer<typeof WorkspaceSetupSnapshotSchema>;
export type WorkspaceSetupStatusResponseMessage = z.infer<
  typeof WorkspaceSetupStatusResponseMessageSchema
>;
export type ProjectPlacementPayload = z.infer<typeof ProjectPlacementPayloadSchema>;
export type WorkspaceStateBucket = z.infer<typeof WorkspaceStateBucketSchema>;
export type WorkspaceDescriptorPayload = z.infer<typeof WorkspaceDescriptorPayloadSchema>;
export type WorkspaceProjectDescriptorPayload = z.infer<
  typeof WorkspaceProjectDescriptorPayloadSchema
>;
export type ProjectListResponseMessage = z.infer<typeof ProjectListResponseMessageSchema>;
export type ShareResourceKind = z.infer<typeof ShareResourceKindSchema>;
export type ShareAudience = z.infer<typeof ShareAudienceSchema>;
export type ShareGroup = z.infer<typeof ShareGroupSchema>;
export type ShareSetting = z.infer<typeof ShareSettingSchema>;
export type ShareListResponse = z.infer<typeof ShareListResponseSchema>;
export type ShareSetResponse = z.infer<typeof ShareSetResponseSchema>;
export type ShareRemoveResponse = z.infer<typeof ShareRemoveResponseSchema>;
export type WorkspaceScriptPayload = z.infer<typeof WorkspaceScriptPayloadSchema>;
export type FetchWorkspacesResponseMessage = z.infer<typeof FetchWorkspacesResponseMessageSchema>;
export type ProjectAddResponse = z.infer<typeof ProjectAddResponseSchema>;
export type ProjectCreateDirectoryResponse = z.infer<typeof ProjectCreateDirectoryResponseSchema>;
export type ScriptStatusUpdateMessage = z.infer<typeof ScriptStatusUpdateMessageSchema>;
export type OpenProjectResponseMessage = z.infer<typeof OpenProjectResponseMessageSchema>;
export type WorkspaceGithubSearchRepositoriesResponse = z.infer<
  typeof WorkspaceGithubSearchRepositoriesResponseSchema
>;
export type ProjectGithubCloneResponse = z.infer<typeof ProjectGithubCloneResponseSchema>;
export type ArchiveWorkspaceResponseMessage = z.infer<typeof ArchiveWorkspaceResponseMessageSchema>;
export type FetchAgentTimelineResponseMessage = z.infer<
  typeof FetchAgentTimelineResponseMessageSchema
>;
export type AgentForkContextResponseMessage = z.infer<typeof AgentForkContextResponseMessageSchema>;
export type AgentRewindResponseMessage = z.infer<typeof AgentRewindResponseMessageSchema>;
export type WorkspaceRecoveryState = z.infer<typeof WorkspaceRecoveryStateSchema>;
export type WorkspaceCreateRequest = z.infer<typeof WorkspaceCreateRequestSchema>;
export type WorkspaceCreateResponse = z.infer<typeof WorkspaceCreateResponseSchema>;
export type AgentPermissionResolvedMessage = z.infer<typeof AgentPermissionResolvedMessageSchema>;
export type ListProviderModelsResponseMessage = z.infer<
  typeof ListProviderModelsResponseMessageSchema
>;
export type ListProviderModesResponseMessage = z.infer<
  typeof ListProviderModesResponseMessageSchema
>;
export type ListProviderFeaturesResponseMessage = z.infer<
  typeof ListProviderFeaturesResponseMessageSchema
>;
export type ListAvailableProvidersResponse = z.infer<typeof ListAvailableProvidersResponseSchema>;
export type DaemonGetStatusResponse = z.infer<typeof DaemonGetStatusResponseSchema>;
export type DiagnosticsResponse = z.infer<typeof DiagnosticsResponseSchema>;
export type GetProvidersSnapshotResponseMessage = z.infer<
  typeof GetProvidersSnapshotResponseMessageSchema
>;
export type ProvidersSnapshotUpdateMessage = z.infer<typeof ProvidersSnapshotUpdateMessageSchema>;
export type RefreshProvidersSnapshotResponseMessage = z.infer<
  typeof RefreshProvidersSnapshotResponseMessageSchema
>;
export type ProviderPresetsDescribeResponseMessage = z.infer<
  typeof ProviderPresetsDescribeResponseMessageSchema
>;
export type ProviderPresetsListResponseMessage = z.infer<
  typeof ProviderPresetsListResponseMessageSchema
>;
export type ProviderPresetsMutationResponseMessage =
  | z.infer<typeof ProviderPresetsSaveResponseMessageSchema>
  | z.infer<typeof ProviderPresetsDeleteResponseMessageSchema>;
export type ProviderDiagnosticResponseMessage = z.infer<
  typeof ProviderDiagnosticResponseMessageSchema
>;
export type ProviderUsageTone = z.infer<typeof ProviderUsageToneSchema>;
export type ProviderUsage = z.infer<typeof ProviderUsageSchema>;
export type ProviderUsageListResponseMessage = z.infer<
  typeof ProviderUsageListResponseMessageSchema
>;
export type ProviderUsageGetRequestMessage = z.infer<typeof ProviderUsageGetRequestMessageSchema>;
export type ProviderUsageGetResponseMessage = z.infer<typeof ProviderUsageGetResponseMessageSchema>;
export type ProviderUsageGetResult = z.infer<typeof ProviderUsageGetResultSchema>;
export type ProviderQuotaPool = z.infer<typeof ProviderQuotaPoolSchema>;
export type ProviderQuotaWindow = z.infer<typeof ProviderQuotaWindowSchema>;
export type UsageLedgerGroup = z.infer<typeof UsageLedgerGroupSchema>;
export type ProviderUsageLedgerResponseMessage = z.infer<
  typeof ProviderUsageLedgerResponseMessageSchema
>;

// Type exports for inbound message types
export type FetchWorkspacesRequestMessage = z.infer<typeof FetchWorkspacesRequestMessageSchema>;
export type ProjectListRequestMessage = z.infer<typeof ProjectListRequestMessageSchema>;
export type SendAgentMessageRequest = z.infer<typeof SendAgentMessageRequestSchema>;
export type CreateAgentRequestMessage = z.infer<typeof CreateAgentRequestMessageSchema>;
export type AgentAttachment = z.infer<typeof AgentAttachmentSchema>;
export type UploadedFileAttachment = z.infer<typeof UploadedFileAttachmentSchema>;
export type ReviewAttachment = z.infer<typeof ReviewAttachmentSchema>;
export type ListProviderFeaturesRequestMessage = z.infer<
  typeof ListProviderFeaturesRequestMessageSchema
>;
export type ProjectIconSource = z.infer<typeof ProjectIconSourceSchema>;
export type CheckoutStatusResponse = z.infer<typeof CheckoutStatusResponseSchema>;
export type CheckoutStatusUpdate = z.infer<typeof CheckoutStatusUpdateSchema>;
export type SubscribeCheckoutDiffResponse = z.infer<typeof SubscribeCheckoutDiffResponseSchema>;
export type CheckoutCommitResponse = z.infer<typeof CheckoutCommitResponseSchema>;
export type CheckoutMergeResponse = z.infer<typeof CheckoutMergeResponseSchema>;
export type CheckoutResetWorkspaceResponse = z.infer<typeof CheckoutResetWorkspaceResponseSchema>;
export type CheckoutPullResponse = z.infer<typeof CheckoutPullResponseSchema>;
export type CheckoutSetBaseResponse = z.infer<typeof CheckoutSetBaseResponseSchema>;
export type CheckoutRebaseResponse = z.infer<typeof CheckoutRebaseResponseSchema>;
export type CheckoutPushResponse = z.infer<typeof CheckoutPushResponseSchema>;
export type CheckoutRefreshResponse = z.infer<typeof CheckoutRefreshResponseSchema>;
export type CheckoutCommitFile = z.infer<typeof CheckoutCommitFileSchema>;
export type CheckoutCommit = z.infer<typeof CheckoutCommitSchema>;
export type ParsedDiffFile = z.infer<typeof ParsedDiffFileSchema>;
export type CheckoutPrCreateResponse = z.infer<typeof CheckoutPrCreateResponseSchema>;
export type CheckoutPrUpdate = z.infer<typeof CheckoutPrUpdateRequestSchema>["action"];
export type CheckoutPrUpdateResponse = z.infer<typeof CheckoutPrUpdateResponseSchema>;
export type CheckoutPrMergeResponse = z.infer<typeof CheckoutPrMergeResponseSchema>;
export type CheckoutPrMergeMethod = z.infer<typeof CheckoutPrMergeRequestSchema>["mergeMethod"];
export type CheckoutForgeSetAutoMergeResponse = z.infer<
  typeof CheckoutForgeSetAutoMergeResponseSchema
>;
export type CheckoutGithubSetAutoMergeResponse = z.infer<
  typeof CheckoutGithubSetAutoMergeResponseSchema
>;
export type CheckoutCheckDetails = z.infer<typeof CheckoutCheckDetailsSchema>;
export type CheckoutPipeline = z.infer<typeof CheckoutPipelineSchema>;
export type CheckoutPipelineStage = z.infer<typeof CheckoutPipelineStageSchema>;
export type CheckoutPipelineJob = z.infer<typeof CheckoutPipelineJobSchema>;
export type CheckoutForgeGetCheckDetailsResponse = z.infer<
  typeof CheckoutForgeGetCheckDetailsResponseSchema
>;
export type CheckoutGithubGetCheckDetailsResponse = z.infer<
  typeof CheckoutGithubGetCheckDetailsResponseSchema
>;
export type PullRequestMergeable = z.infer<typeof CheckoutPrStatusSchema>["mergeable"];
export type CheckoutPrStatusResponse = z.infer<typeof CheckoutPrStatusResponseSchema>;
export type PullRequestTimelineItem = z.infer<typeof PullRequestTimelineItemSchema>;
export type CheckoutGithubBrowseRequest = z.infer<typeof CheckoutGithubBrowseRequestSchema>;
export type CheckoutGithubBrowseResponse = z.infer<typeof CheckoutGithubBrowseResponseSchema>;
export type CheckoutGithubChangeRequest = z.infer<typeof CheckoutGithubChangeRequestSchema>;
export type CheckoutGithubChangeResponse = z.infer<typeof CheckoutGithubChangeResponseSchema>;
export type GithubAccountRequest = z.infer<typeof GithubAccountRequestSchema>;
export type GithubAccountResponse = z.infer<typeof GithubAccountResponseSchema>;
export type WorkspacePrFollowSetRequest = z.infer<typeof WorkspacePrFollowSetRequestSchema>;
export type WorkspacePrFollowSetResponse = z.infer<typeof WorkspacePrFollowSetResponseSchema>;
export type CheckoutPrDiffRequest = z.infer<typeof CheckoutPrDiffRequestSchema>;
export type CheckoutPrDiffResponse = z.infer<typeof CheckoutPrDiffResponseSchema>;
export type CheckoutPrRerunRequest = z.infer<typeof CheckoutPrRerunRequestSchema>;
export type CheckoutPrRerunResponse = z.infer<typeof CheckoutPrRerunResponseSchema>;
export type PullRequestTimelineResponse = z.infer<typeof PullRequestTimelineResponseSchema>;
export type CheckoutSwitchBranchResponse = z.infer<typeof CheckoutSwitchBranchResponseSchema>;
export type StashSaveResponse = z.infer<typeof StashSaveResponseSchema>;
export type StashPopResponse = z.infer<typeof StashPopResponseSchema>;
export type StashListResponse = z.infer<typeof StashListResponseSchema>;
export type BranchSuggestionsResponse = z.infer<typeof BranchSuggestionsResponseSchema>;
export type ForgeSearchItem = z.infer<typeof ForgeSearchItemSchema>;
export type ForgeSearchKind = "issue" | "change_request";
export type ForgeSearchRequest = z.infer<typeof ForgeSearchRequestSchema>;
export type ForgeSearchResponse = z.infer<typeof ForgeSearchResponseSchema>;
export type GitHubSearchRequest = z.infer<typeof GitHubSearchRequestSchema>;
export type GitHubSearchResponse = z.infer<typeof GitHubSearchResponseSchema>;
export type CreatePaseoWorktreeRequest = z.infer<typeof CreatePaseoWorktreeRequestSchema>;
export type DirectorySuggestionsResponse = z.infer<typeof DirectorySuggestionsResponseSchema>;
export type PaseoWorktreeListResponse = z.infer<typeof PaseoWorktreeListResponseSchema>;
export type PaseoWorktreeArchiveResponse = z.infer<typeof PaseoWorktreeArchiveResponseSchema>;
export type ProjectGithubCloneProtocol = z.infer<typeof ProjectGithubCloneProtocolSchema>;
export type FileExplorerResponse = z.infer<typeof FileExplorerResponseSchema>;
export type FileVersion = z.infer<typeof FileVersionSchema>;
export type FileWriteResult = z.infer<typeof FileWriteResultSchema>;
export type ProjectIconResponse = z.infer<typeof ProjectIconResponseSchema>;
export type ProjectIconGetResponse = z.infer<typeof ProjectIconGetResponseSchema>;
export type ProjectIcon = z.infer<typeof ProjectIconSchema>;
export type FileDownloadTokenResponse = z.infer<typeof FileDownloadTokenResponseSchema>;
export type FileUploadResponse = z.infer<typeof FileUploadResponseSchema>;
export type ListCommandsResponse = z.infer<typeof ListCommandsResponseSchema>;

// Terminal message types
export type ListTerminalsResponse = z.infer<typeof ListTerminalsResponseSchema>;
export type CreateTerminalRequest = z.infer<typeof CreateTerminalRequestSchema>;
export type CreateTerminalResponse = z.infer<typeof CreateTerminalResponseSchema>;
export type SubscribeTerminalRequest = z.infer<typeof SubscribeTerminalRequestSchema>;
export type SubscribeTerminalResponse = z.infer<typeof SubscribeTerminalResponseSchema>;
export type TerminalInput = z.infer<typeof TerminalInputSchema>;
export type TerminalCell = z.infer<typeof TerminalCellSchema>;
export type TerminalState = z.infer<typeof TerminalStateSchema>;
export type CloseItemsResponse = z.infer<typeof CloseItemsResponseSchema>;
export type KillTerminalResponse = z.infer<typeof KillTerminalResponseSchema>;
export type CaptureTerminalResponse = z.infer<typeof CaptureTerminalResponseSchema>;

// ============================================================================
// WebSocket Level Messages (wraps session messages)
// ============================================================================

// WebSocket-only messages (not session messages)
export const WSPingMessageSchema = z.object({
  type: z.literal("connection.ping"),
});

export const WSPongMessageSchema = z.object({
  type: z.literal("connection.pong"),
});

export const WSRecordingStateMessageSchema = z.object({
  type: z.literal("recording_state"),
  isRecording: z.boolean(),
});

// Wrapped session message
export const WSSessionInboundSchema = z.object({
  type: z.literal("session"),
  message: SessionInboundMessageSchema,
});

export const WSSessionOutboundSchema = z.object({
  type: z.literal("session"),
  message: SessionOutboundMessageSchema,
});

// Complete WebSocket message schemas
export const WSInboundMessageSchema = z.discriminatedUnion("type", [
  WSPingMessageSchema,
  WSRecordingStateMessageSchema,
  WSSessionInboundSchema,
]);

export const WSOutboundMessageSchema = z.discriminatedUnion("type", [
  WSPongMessageSchema,
  WSSessionOutboundSchema,
]);

export type WSOutboundMessage = z.infer<typeof WSOutboundMessageSchema>;

// ============================================================================
// Helper functions for message conversion
// ============================================================================

export function parseServerInfoStatusPayload(payload: unknown): ServerInfoStatusPayload | null {
  const parsed = ServerInfoStatusPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  return parsed.data;
}

export type UsageReportEntry = z.infer<typeof UsageReportEntrySchema>;
export type UsageReport = z.infer<typeof UsageReportSchema>;
export type UsageProblem = z.infer<typeof UsageProblemSchema>;
