import {
  createDaemonConnection,
  type DaemonConnection,
  type MessageMetrics,
} from "./protocol/connection.js";
import type { HubShareResourceKind } from "./hub/index.js";
import type { Payload } from "./protocol/types.js";
import type { BotMethod, BotParams, BotResult } from "@ait/protocol/bot/rpc-schemas";
import type { ScheduleCadence, ScheduleTarget } from "@ait/protocol/schedule/types";
import { subscribeTimeline, type TimelineMessage } from "./timeline-subscription/index.js";
import { ProviderSnapshotUpdates } from "./provider-snapshots/index.js";
import {
  ConnectionSubscriptions,
  type OwnedSubscription,
  DEFAULT_CLIENT_CAPABILITIES,
  type TimelineSubscription,
} from "./connection/index.js";
import type { ObservationRequest } from "./connection/legacy.js";
import { CreationClient } from "./creation/index.js";
import { SubscriptionCleanup } from "./connection/cleanup.js";
import { PermissionResponses, PERMISSION_RESPONSE_TIMEOUT_MS } from "./permission-response.js";
export {
  PermissionResponses,
  PermissionOutcomeUnknownError,
  PERMISSION_RESPONSE_TIMEOUT_MS,
} from "./permission-response.js";
import type { CreationSnapshot } from "@ait/protocol/messages";
import type { z } from "zod";
import type { SessionEventSubscription } from "@ait/protocol/messages";
export type {
  AgentTimelineExportOptions,
  AgentTimelineExportResult,
  AgentTimelineExportCancelResult,
} from "@ait/protocol/messages";
import type {
  ShareAudience,
  AccessRule,
  RecentDenial,
  ShareGrant,
  ShareListResponse,
  ShareRemoveResponse,
  ShareResourceKind,
  ShareSetResponse,
} from "@ait/protocol/messages";
import type { ClientCapability } from "@ait/protocol/client-capabilities";
import {
  AgentCreateFailedStatusPayloadSchema,
  AgentTimelineExportResultSchema,
  AgentTimelineExportCancelResultSchema,
  type AgentTimelineExportOptions,
  type AgentTimelineExportResult,
  type AgentTimelineExportCancelResult,
  AgentRefreshedStatusPayloadSchema,
  AgentResumedStatusPayloadSchema,
  parseServerInfoStatusPayload,
  RenameTerminalResponseSchema,
  RestartRequestedStatusPayloadSchema,
  DaemonUpdateResponseSchema,
  SessionInboundMessageSchema,
  type ActiveTurnBehavior,
  type ServerInfoStatusPayload,
} from "@ait/protocol/messages";
import { validateWSOutboundMessage } from "@ait/protocol/validation/ws-outbound";
import type { AgentMessagePlacement, AgentQueueUpdateAction } from "@ait/protocol/agent-types";
import type {
  AgentStreamEventPayload,
  AgentSnapshotPayload,
  UpdateAgentQueueResponseMessage,
  ProjectPlacementPayload,
  AgentPermissionResolvedMessage,
  CreateAgentRequestMessage,
  CreatePaseoWorktreeRequest,
  FileDownloadTokenResponse,
  FileUploadResponse,
  FileExplorerResponse,
  FileVersion,
  FileWriteResult,
  FetchAgentTimelineResponseMessage,
  AgentForkContextResponseMessage,
  GitSetupOptions,
  CheckoutStatusResponse,
  CheckoutCommit,
  ParsedDiffFile,
  CheckoutCommitResponse,
  CheckoutMergeResponse,
  CheckoutResetWorkspaceResponse,
  CheckoutPullResponse,
  CheckoutSetBaseResponse,
  CheckoutRebaseResponse,
  CheckoutPushResponse,
  CheckoutRefreshResponse,
  CheckoutPrCreateResponse,
  CheckoutPrUpdate,
  CheckoutPrUpdateResponse,
  CheckoutPrMergeResponse,
  CheckoutPrMergeMethod,
  CheckoutForgeSetAutoMergeResponse,
  CheckoutGithubSetAutoMergeResponse,
  CheckoutForgeGetCheckDetailsResponse,
  CheckoutGithubGetCheckDetailsResponse,
  CheckoutPrStatusResponse,
  CheckoutGithubBrowseRequest,
  CheckoutGithubBrowseResponse,
  CheckoutGithubChangeRequest,
  CheckoutGithubChangeResponse,
  GithubAccountRequest,
  GithubAccountResponse,
  WorkspacePrFollowSetRequest,
  WorkspacePrFollowSetResponse,
  CheckoutPrDiffRequest,
  CheckoutPrDiffResponse,
  CheckoutPrRerunRequest,
  CheckoutPrRerunResponse,
  PullRequestTimelineResponse,
  CheckoutSwitchBranchResponse,
  StashSaveResponse,
  StashPopResponse,
  StashListResponse,
  BranchSuggestionsResponse,
  ForgeSearchResponse,
  ForgeSearchRequest,
  GitHubSearchResponse,
  GitHubSearchRequest,
  DirectorySuggestionsResponse,
  PaseoWorktreeListResponse,
  PaseoWorktreeArchiveResponse,
  ProjectIconSource,
  ProjectIconResponse,
  ProjectIconGetResponse,
  ProjectAddResponse,
  ProjectCreateDirectoryResponse,
  OpenProjectResponseMessage,
  WorkspaceGithubSearchRepositoriesResponse,
  ProjectGithubCloneProtocol,
  ProjectGithubCloneResponse,
  ArchiveWorkspaceResponseMessage,
  WorkspaceSetupStatusResponseMessage,
  ListCommandsResponse,
  ListProviderFeaturesResponseMessage,
  ListProviderModelsResponseMessage,
  ListProviderModesResponseMessage,
  ListAvailableProvidersResponse,
  GetProvidersSnapshotResponseMessage,
  RefreshProvidersSnapshotResponseMessage,
  ProviderConnectionAction,
  ProviderConnectionResponseMessage,
  ProviderDiagnosticResponseMessage,
  ProviderPreset,
  ProviderPresetsDescribeResponseMessage,
  ProviderPresetsListResponseMessage,
  ProviderPresetsMutationResponseMessage,
  ProviderUsageListResponseMessage,
  AgentStatistics,
  ProviderUsageLedgerResponseMessage,
  UsageLedgerGroup,
  DaemonGetStatusResponse,
  DiagnosticsResponse,
  AgentRewindResponseMessage,
  SideAskResponseMessage,
  SideHistoryResponseMessage,
  SideTransferResponseMessage,
  ListTerminalsResponse,
  CreateTerminalResponse,
  SubscribeTerminalResponse,
  SubscribeTerminalRequest,
  CloseItemsResponse,
  KillTerminalResponse,
  CaptureTerminalResponse,
  TerminalInput,
  SessionInboundMessage,
  SessionOutboundMessage,
  SendAgentMessageRequest,
  PaseoConfigRaw,
  PaseoConfigRevision,
  WorkspaceCreateRequest,
  WorkspaceRecoveryState,
  AgentSkillSelection,
  AgentSkillsStatus,
  AgentSkillsSaveResult,
} from "@ait/protocol/messages";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentProviderNotice,
  AgentProvider,
  AgentSessionConfig,
} from "@ait/protocol/agent-types";
import type {
  AgentConfigApply,
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
} from "@ait/protocol/messages";
import { isRelayClientWebSocketUrl } from "@ait/protocol/daemon-endpoints";
import {
  asUint8Array,
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  decodeTerminalStreamFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@ait/protocol/binary-frames/index";
import {
  createWebSocketTransportFactory,
  defaultWebSocketFactory,
  describeTransportClose,
  describeTransportError,
  type DaemonTransportFactory,
  type WebSocketFactory,
} from "./daemon-client-transport.js";
import { describeValidationIssues, formatDiagnosticFields } from "./diagnostic-log.js";
import { normalizeListProviderFeaturesPayload } from "./compat/normalize-provider-features.js";
import {
  normalizeListProviderModelsPayload,
  normalizeProviderSnapshotUpdateMessage,
  normalizeProvidersSnapshotPayload,
} from "./compat/normalize-provider-models.js";
import { TerminalStreamRouter, type TerminalStreamEvent } from "./terminal-stream-router.js";
import type { BrowserAutomationExecuteResponse } from "@ait/protocol/browser-automation/rpc-schemas";

export interface Logger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

const consoleLogger: Logger = {
  debug: () => {},
  info: (obj, msg) => console.log(msg, formatDiagnosticFields(obj)),
  warn: (obj, msg) => console.warn(msg, formatDiagnosticFields(obj)),
  error: (obj, msg) => console.error(msg, formatDiagnosticFields(obj)),
};

const perfNow: () => number =
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? () => performance.now()
    : () => Date.now();

const PROJECT_GITHUB_CLONE_TIMEOUT_MS = 5 * 60 * 1000;

interface ImportAgentInputBase {
  cwd?: string;
  workspaceId?: string;
  labels?: Record<string, string>;
}

export type ImportAgentInput =
  | (ImportAgentInputBase & {
      providerId: string;
      providerHandleId: string;
    })
  | (ImportAgentInputBase & {
      provider: AgentProvider;
      sessionId: string;
    });

function normalizePassword(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  return value.length > 0 ? value : null;
}

function extractCorrelatedResponseIdentity(input: unknown): CorrelatedResponseIdentity | null {
  if (!input || typeof input !== "object") {
    return null;
  }

  const envelope = input as { type?: unknown; message?: unknown };
  if (envelope.type !== "session" || !envelope.message || typeof envelope.message !== "object") {
    return null;
  }

  const message = envelope.message as { type?: unknown; payload?: unknown };
  if (
    typeof message.type !== "string" ||
    !(
      message.type === "rpc_error" ||
      message.type.endsWith("_response") ||
      message.type.endsWith(".response") ||
      message.type.endsWith("/response")
    )
  ) {
    return null;
  }
  if (!message.payload || typeof message.payload !== "object") {
    return null;
  }

  const payload = message.payload as { requestId?: unknown };
  if (typeof payload.requestId !== "string") {
    return null;
  }

  return {
    requestId: payload.requestId,
    responseType: message.type,
  };
}

export type {
  DaemonTransport,
  DaemonTransportFactory,
  WebSocketFactory,
  WebSocketLike,
} from "./daemon-client-transport.js";

export type { TerminalStreamEvent };

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string }
  | { status: "disposed" };

export type DaemonEvent =
  | {
      type: "agent.update";
      agentId: string;
      payload: Extract<SessionOutboundMessage, { type: "agent.update" }>["payload"];
    }
  | {
      type: "workspace.update";
      workspaceId: string;
      payload: Extract<SessionOutboundMessage, { type: "workspace.update" }>["payload"];
    }
  | {
      type: "project.update";
      payload: Extract<SessionOutboundMessage, { type: "project.update" }>["payload"];
    }
  | {
      type: "workspace.setup.progress";
      workspaceId: string;
      payload: Extract<SessionOutboundMessage, { type: "workspace.setup.progress" }>["payload"];
    }
  | {
      type: "agent.stream";
      agentId: string;
      event: AgentStreamEventPayload;
      timestamp: string;
      seq?: number;
      epoch?: string;
    }
  | { type: "status"; payload: { status: string } & Record<string, unknown> }
  | { type: "agent.delete.response"; agentId: string }
  | {
      type: "agent.permission.request";
      agentId: string;
      request: AgentPermissionRequest;
    }
  | {
      type: "agent.permission.resolved";
      agentId: string;
      requestId: string;
      resolution: AgentPermissionResponse;
    }
  | {
      type: "provider.snapshot.update";
      payload: Extract<SessionOutboundMessage, { type: "provider.snapshot.update" }>["payload"];
    }
  | { type: "error"; message: string };

export type DaemonEventHandler = (event: DaemonEvent) => void;

export interface DaemonClientConfig {
  /** Deliver compact bodies/hash references to a caller-owned snapshot cache.
   * The default keeps public SDK snapshot entries expanded. */
  providerSnapshots?: "wire";
  url: string;
  clientId: string;
  clientType?: "mobile" | "browser" | "cli" | "mcp";
  appVersion?: string;
  runtimeGeneration?: number | null;
  password?: string;
  authHeader?: string;
  suppressSendErrors?: boolean;
  /** Raw frame transport; Rust v1 negotiation and encoding are owned by this client. */
  transportFactory?: DaemonTransportFactory;
  guestScope?: HubShareResourceKind;
  webSocketFactory?: WebSocketFactory;
  logger?: Logger;
  connectTimeoutMs?: number;
  reconnect?: {
    enabled?: boolean;
    baseDelayMs?: number;
    maxDelayMs?: number;
  };
  trace?: DaemonClientTrace;
  capabilities?: Partial<Record<ClientCapability, unknown>>;
}

export interface DaemonClientTrace {
  isEnabled(): boolean;
  beginSection(name: string, args?: Record<string, string>): void;
  endSection(): void;
}

export interface SendMessageOptions {
  messageId?: string;
  activeTurnBehavior?: ActiveTurnBehavior;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: SendAgentMessageRequest["attachments"];
}

type AgentConfigOverrides = Partial<Omit<AgentSessionConfig, "provider" | "cwd">>;

export interface CreateAgentRequestOptions extends AgentConfigOverrides {
  agentId?: string;
  onEvent?: (snapshot: CreationSnapshot) => void;
  config?: AgentSessionConfig;
  modelPreset?: CreateAgentRequestMessage["modelPreset"];
  provider?: AgentProvider;
  cwd?: string;
  env?: CreateAgentRequestMessage["env"];
  workspaceId?: string;
  callerAgentId?: string;
  initialPrompt?: string;
  idempotencyKey?: string;
  clientMessageId?: string;
  outputSchema?: Record<string, unknown>;
  images?: CreateAgentRequestMessage["images"];
  attachments?: CreateAgentRequestMessage["attachments"];
  git?: GitSetupOptions;
  worktree?: CreateAgentRequestMessage["worktree"];
  autoArchive?: CreateAgentRequestMessage["autoArchive"];
  // COMPAT(createAgentWorktree): low-level old callers may still send the
  // create-agent worktree field. Added in v0.2.0; remove after 2027-01-17.
  worktreeName?: string;
  requestId?: string;
  labels?: Record<string, string>;
}

export interface CreateWorkspaceRequestOptions {
  source: WorkspaceCreateRequest["source"];
  title?: string;
  idempotencyKey?: string;
  workspaceId?: string;
  agent?: Omit<
    CreateAgentRequestOptions,
    "workspaceId" | "onEvent" | "worktree" | "git" | "worktreeName" | "idempotencyKey" | "requestId"
  >;
  onEvent?: (snapshot: CreationSnapshot) => void;
  firstAgentContext?: WorkspaceCreateRequest["firstAgentContext"];
  requestId?: string;
}

export interface CreatePaseoWorktreeInput extends Pick<
  CreatePaseoWorktreeRequest,
  | "cwd"
  | "projectId"
  | "worktreeSlug"
  | "firstAgentContext"
  | "refName"
  | "action"
  | "checkoutSource"
  | "githubPrNumber"
> {}

type CheckoutStatusPayload = CheckoutStatusResponse["payload"];
interface CheckoutDiffCompare {
  mode: "uncommitted" | "base" | "all";
  baseRef?: string;
  ignoreWhitespace?: boolean;
}
type SubscribeCheckoutDiffPayload = Extract<
  SessionOutboundMessage,
  { type: "checkout.diff.subscribe.response" }
>["payload"];
type CheckoutCommitPayload = CheckoutCommitResponse["payload"];
type CheckoutMergePayload = CheckoutMergeResponse["payload"];
type CheckoutResetWorkspacePayload = CheckoutResetWorkspaceResponse["payload"];
type CheckoutPullPayload = CheckoutPullResponse["payload"];
type CheckoutSetBasePayload = CheckoutSetBaseResponse["payload"];
type CheckoutRebasePayload = CheckoutRebaseResponse["payload"];
type CheckoutPushPayload = CheckoutPushResponse["payload"];
type CheckoutRefreshPayload = CheckoutRefreshResponse["payload"];
type CheckoutPrCreatePayload = CheckoutPrCreateResponse["payload"];
type CheckoutPrMergePayload = CheckoutPrMergeResponse["payload"];
type CheckoutForgeSetAutoMergePayload = CheckoutForgeSetAutoMergeResponse["payload"];
type CheckoutGithubSetAutoMergePayload = CheckoutGithubSetAutoMergeResponse["payload"];
type CheckoutForgeGetCheckDetailsPayload = CheckoutForgeGetCheckDetailsResponse["payload"];
type CheckoutGithubGetCheckDetailsPayload = CheckoutGithubGetCheckDetailsResponse["payload"];
type CheckoutPrStatusPayload = CheckoutPrStatusResponse["payload"];
type PullRequestTimelinePayload = PullRequestTimelineResponse["payload"];
type CheckoutSwitchBranchPayload = CheckoutSwitchBranchResponse["payload"];
type StashSavePayload = StashSaveResponse["payload"];
type StashPopPayload = StashPopResponse["payload"];
type StashListPayload = StashListResponse["payload"];
type BranchSuggestionsPayload = BranchSuggestionsResponse["payload"];
type ForgeSearchPayload = ForgeSearchResponse["payload"];
type GitHubSearchPayload = GitHubSearchResponse["payload"];
type DirectorySuggestionsPayload = DirectorySuggestionsResponse["payload"];
type PaseoWorktreeListPayload = PaseoWorktreeListResponse["payload"];
type PaseoWorktreeArchivePayload = PaseoWorktreeArchiveResponse["payload"];
type CreatePaseoWorktreePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.worktree.create.response" }
>["payload"];
type WorkspaceCreatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.create.response" }
>["payload"];
type FileExplorerPayload = FileExplorerResponse["payload"];
export type FileExplorerDirectoryPayload = NonNullable<FileExplorerPayload["directory"]>;
type LegacyFileExplorerFilePayload = NonNullable<FileExplorerPayload["file"]>;
export interface FileReadResult {
  bytes: Uint8Array;
  mime: string;
  size: number;
  path: string;
  kind: LegacyFileExplorerFilePayload["kind"];
  modifiedAt: string;
  revision?: string;
}
export interface FileUploadInput {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array | ArrayBuffer;
  modifiedAt?: string;
  requestId?: string;
  chunkSize?: number;
}
export type FileUploadResult = FileUploadResponse["payload"];
type FileDownloadTokenPayload = FileDownloadTokenResponse["payload"];
type ListProviderFeaturesPayload = ListProviderFeaturesResponseMessage["payload"];
type ListProviderModelsPayload = ListProviderModelsResponseMessage["payload"];
type ListProviderModesPayload = ListProviderModesResponseMessage["payload"];
type ListAvailableProvidersPayload = ListAvailableProvidersResponse["payload"];
type GetProvidersSnapshotPayload = GetProvidersSnapshotResponseMessage["payload"];
type RefreshProvidersSnapshotPayload = RefreshProvidersSnapshotResponseMessage["payload"];
type ProviderDiagnosticPayload = ProviderDiagnosticResponseMessage["payload"];
type ProviderPresetDescriptorPayload = ProviderPresetsDescribeResponseMessage["payload"];
type ProviderPresetListPayload = ProviderPresetsListResponseMessage["payload"];
type ProviderPresetMutationPayload = ProviderPresetsMutationResponseMessage["payload"];
type ProviderPresetInput = ProviderPreset;
type ProviderUsageListPayload = ProviderUsageListResponseMessage["payload"];
type ProviderUsageLedgerPayload = ProviderUsageLedgerResponseMessage["payload"];
type DaemonStatusPayload = DaemonGetStatusResponse["payload"];
type DiagnosticsPayload = DiagnosticsResponse["payload"];
type ReadProjectConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "project.config.read.response" }
>["payload"];
type WriteProjectConfigPayload = Extract<
  SessionOutboundMessage,
  { type: "project.config.write.response" }
>["payload"];

type ListCommandsPayload = ListCommandsResponse["payload"] & {
  ownershipApplicable: boolean;
  ownershipComplete: boolean;
};
type ListCommandsDraftConfig = Pick<
  AgentSessionConfig,
  "provider" | "cwd" | "modeId" | "model" | "thinkingOptionId" | "featureValues"
>;
export interface WriteProjectConfigInput {
  repoRoot: string;
  config: PaseoConfigRaw;
  expectedRevision: PaseoConfigRevision | null;
  requestId?: string;
}
interface ListCommandsOptions {
  agentId: string;
  requestId?: string;
  draftConfig?: ListCommandsDraftConfig;
}
type LegacyListCommandsOptions = Omit<ListCommandsOptions, "agentId">;
type SetVoiceModePayload = Extract<
  SessionOutboundMessage,
  { type: "voice.mode.set.response" }
>["payload"];
type DictationFinishAcceptedPayload = Extract<
  SessionOutboundMessage,
  { type: "dictation.stream.finish.accepted" }
>["payload"];
type AgentPermissionResolvedPayload = AgentPermissionResolvedMessage["payload"];
type ListTerminalsPayload = ListTerminalsResponse["payload"];
type CreateTerminalPayload = CreateTerminalResponse["payload"];
export type RenameTerminalResult = z.infer<typeof RenameTerminalResponseSchema>["payload"];
type SubscribeTerminalPayload = SubscribeTerminalResponse["payload"];
type CloseItemsPayload = CloseItemsResponse["payload"];
type KillTerminalPayload = KillTerminalResponse["payload"];
type CaptureTerminalPayload = CaptureTerminalResponse["payload"];
type ScheduleCreatePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.create.response" }
>["payload"];
type ScheduleListPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.list.response" }
>["payload"];
type ScheduleInspectPayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.inspect.response" }
>["payload"];
type SchedulePausePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.pause.response" }
>["payload"];
type ScheduleResumePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.resume.response" }
>["payload"];
type ScheduleDeletePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.delete.response" }
>["payload"];
type ScheduleRunOncePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.run_once.response" }
>["payload"];
type ScheduleUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "schedule.update.response" }
>["payload"];
export type FetchAgentTimelinePayload = FetchAgentTimelineResponseMessage["payload"];
export type AgentForkContextPayload = AgentForkContextResponseMessage["payload"];

export type FetchAgentTimelineDirection = FetchAgentTimelinePayload["direction"];
export type FetchAgentTimelineProjection = FetchAgentTimelinePayload["projection"];
export type FetchAgentTimelineCursor = NonNullable<FetchAgentTimelinePayload["startCursor"]>;
export interface FetchAgentOptions {
  agentId: string;
  requestId?: string;
  timeout?: number;
}
type LegacyFetchAgentOptions = Omit<FetchAgentOptions, "agentId">;
export interface FetchAgentTimelineOptions {
  direction?: FetchAgentTimelineDirection;
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  projection?: FetchAgentTimelineProjection;
  mergeWindow?: boolean;
  /** Permit a durable page before native hydration; revalidate if historyNeedsRefresh is true. */
  allowCached?: boolean;
  requestId?: string;
  timeout?: number;
}

export interface AgentTimelineSearchOptions {
  agentId: string;
  query: string;
  cursor?: number;
}

export type AgentTimelineSearchPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.timeline.search.response" }
>["payload"];

export type AgentTimelinePromptIndexPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.timeline.list_prompts.response" }
>["payload"];

export type ProviderSubagentListPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.list.response" }
>["payload"];
export type ProviderSubagentTimelinePayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.timeline.get.response" }
>["payload"];
export interface FetchProviderSubagentTimelineOptions {
  direction?: ProviderSubagentTimelinePayload["direction"];
  cursor?: FetchAgentTimelineCursor;
  limit?: number;
  requestId?: string;
  timeout?: number;
}

// COMPAT(daemon-client-object-options): added in v0.1.102; remove after
// 2026-12-29 once SDK callers have migrated to object parameters.
function normalizeFetchAgentOptions(
  input: FetchAgentOptions | string,
  legacyOptions?: LegacyFetchAgentOptions | string,
): FetchAgentOptions {
  if (typeof input !== "string") {
    return input;
  }
  if (typeof legacyOptions === "string") {
    return { agentId: input, requestId: legacyOptions };
  }
  return { agentId: input, ...legacyOptions };
}

function normalizeListCommandsOptions(
  input: ListCommandsOptions | string,
  legacyOptions?: LegacyListCommandsOptions | string,
): ListCommandsOptions {
  if (typeof input !== "string") {
    return input;
  }
  if (typeof legacyOptions === "string") {
    return { agentId: input, requestId: legacyOptions };
  }
  return { agentId: input, ...legacyOptions };
}
export interface AgentForkContextOptions {
  boundaryCursor?: FetchAgentTimelineCursor;
  boundaryMessageId?: string;
  requestId?: string;
}

export interface AgentContextCompactOptions {
  cwd: string;
  provider: string;
  model?: string | null;
  thinkingOptionId?: string | null;
  context: string;
  requestId?: string;
}

type AgentRefreshedStatusPayload = z.infer<typeof AgentRefreshedStatusPayloadSchema>;
type RestartRequestedStatusPayload = z.infer<typeof RestartRequestedStatusPayloadSchema>;
export interface DaemonStatusOptions {
  requestId?: string;
  timeout?: number;
}
type DaemonUpdateResponse = z.infer<typeof DaemonUpdateResponseSchema>;
type FetchAgentsPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.list.response" }
>["payload"];
type FetchAgentsRequest = Extract<SessionInboundMessage, { type: "agent.list.request" }>;
export type FetchAgentsOptions = Omit<FetchAgentsRequest, "type" | "requestId"> & {
  signal?: AbortSignal;
  requestId?: string;
  timeout?: number;
};
export type FetchAgentsEntry = FetchAgentsPayload["entries"][number];
export type FetchAgentsPageInfo = FetchAgentsPayload["pageInfo"];
type FetchAgentHistoryPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.history.get.response" }
>["payload"];
type FetchAgentHistoryRequest = Extract<
  SessionInboundMessage,
  { type: "agent.history.get.request" }
>;
export type FetchAgentHistoryOptions = Omit<FetchAgentHistoryRequest, "type" | "requestId"> & {
  requestId?: string;
};
export type FetchAgentHistoryEntry = FetchAgentHistoryPayload["entries"][number];
export type FetchAgentHistoryPageInfo = FetchAgentHistoryPayload["pageInfo"];
type FetchRecentProviderSessionsPayload = Extract<
  SessionOutboundMessage,
  { type: "provider.sessions.recent.list.response" }
>["payload"];
type FetchRecentProviderSessionsRequest = Extract<
  SessionInboundMessage,
  { type: "provider.sessions.recent.list.request" }
>;
export type FetchRecentProviderSessionsOptions = Omit<
  FetchRecentProviderSessionsRequest,
  "type" | "requestId"
> & {
  requestId?: string;
};
export type FetchRecentProviderSessionEntry = FetchRecentProviderSessionsPayload["entries"][number];
type FetchProviderSessionPreviewPayload = Extract<
  SessionOutboundMessage,
  { type: "provider.sessions.preview.get.response" }
>["payload"];
type FetchProviderSessionPreviewRequest = Extract<
  SessionInboundMessage,
  { type: "provider.sessions.preview.get.request" }
>;
export type FetchProviderSessionPreviewOptions = Omit<
  FetchProviderSessionPreviewRequest,
  "type" | "requestId"
> & {
  requestId?: string;
};
export type FetchProviderSessionPreviewEntry =
  FetchProviderSessionPreviewPayload["entries"][number];
type FetchWorkspacesPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.list.response" }
>["payload"];
type FetchWorkspacesRequest = Extract<SessionInboundMessage, { type: "workspace.list.request" }>;
export type FetchWorkspacesOptions = Omit<FetchWorkspacesRequest, "type" | "requestId"> & {
  signal?: AbortSignal;
  requestId?: string;
};
export type WorkspaceNotepadPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.notepad.get.response" }
>["payload"];
export type WorkspaceNotepadWritePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.notepad.write.response" }
>["payload"];
export type SuperWorkspaceMemberPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.member.add.response" }
>["payload"];
export type WorkspaceDirectoryApplyPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.directory.apply.response" }
>["payload"];
export type WorkspaceTurnRewindPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.turn.rewind.response" }
>["payload"];
export type WorkspaceTurnForkPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.turn.fork.response" }
>["payload"];
export type WorkspaceStoragePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.storage.get.response" }
>["payload"];
export type WorkspaceStorageCompactPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.storage.compact.response" }
>["payload"];
export type WorkspaceStorageDoctorPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.storage.doctor.response" }
>["payload"];
export type WorkspaceLabelListPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.list.response" }
>["payload"];
export type WorkspaceLabelAssignmentPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.assignment.set.response" }
>["payload"];
export type WorkspaceLabelUpdatePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.update.response" }
>["payload"];
export type WorkspaceLabelDeletePayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.delete.response" }
>["payload"];
export type WorkspaceLabelDeleteInspectPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.delete.inspect.response" }
>["payload"];
export type ProjectListPayload = Extract<
  SessionOutboundMessage,
  { type: "project.list.response" }
>["payload"];
type ProjectListRequest = Extract<SessionInboundMessage, { type: "project.list.request" }>;
export type ProjectListOptions = Omit<ProjectListRequest, "type" | "requestId"> & {
  requestId?: string;
};
export interface CreateScheduleOptions {
  quotaFailureId?: string;
  workspaceId: string;
  startAt?: string;
  prompt: string;
  name?: string | null;
  cadence: ScheduleCadence;
  target: ScheduleTarget | { type: "self"; agentId: string };
  maxRuns?: number;
  expiresAt?: string;
  runOnCreate?: boolean;
  requestId?: string;
}
export interface InspectScheduleOptions {
  id: string;
  requestId?: string;
}
export interface UpdateScheduleNewAgentConfig {
  provider?: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  archiveOnFinish?: boolean;
  isolation?: "local" | "worktree";
  cwd?: string;
}
export interface UpdateScheduleOptions {
  workspaceId?: string;
  target?: ScheduleTarget;
  startAt?: string | null;
  id: string;
  name?: string | null;
  prompt?: string;
  cadence?: ScheduleCadence;
  newAgentConfig?: UpdateScheduleNewAgentConfig;
  maxRuns?: number | null;
  expiresAt?: string | null;
  requestId?: string;
}
export interface RenameTerminalInput {
  terminalId: string;
  title: string;
  requestId?: string;
}
type OpenProjectPayload = OpenProjectResponseMessage["payload"];
type ProjectAddPayload = ProjectAddResponse["payload"];
export type ProjectCreateDirectoryPayload = ProjectCreateDirectoryResponse["payload"];
export type WorkspaceGithubSearchRepositoriesPayload =
  WorkspaceGithubSearchRepositoriesResponse["payload"];
type ProjectGithubClonePayload = ProjectGithubCloneResponse["payload"];
type ArchiveWorkspacePayload = ArchiveWorkspaceResponseMessage["payload"];
type WorkspaceSetupStatusPayload = WorkspaceSetupStatusResponseMessage["payload"];

export interface FetchAgentResult {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload | null;
}

export interface WaitForFinishResult {
  status: "idle" | "error" | "permission" | "timeout";
  final: AgentSnapshotPayload | null;
  error: string | null;
  lastMessage: string | null;
}

interface Waiter<T> {
  predicate: (msg: SessionOutboundMessage) => T | null;
  resolve(value: T): void;
  reject(error: Error): void;
  timeoutHandle: ReturnType<typeof setTimeout> | null;
  requestId?: string;
}

interface WaitHandle<T> {
  promise: Promise<T>;
  cancel: (error: Error) => void;
}

interface WaitOptions {
  skipQueue?: boolean;
  requestId?: string;
}

interface CorrelatedResponseIdentity {
  requestId: string;
  responseType?: string;
}

interface PendingBinaryFileRead {
  cwd: string;
  path: string;
  maxBytes?: number;
}

interface BinaryFileTransferState extends PendingBinaryFileRead {
  mime: string;
  size: number;
  encoding: Extract<
    FileTransferFrame,
    { opcode: typeof FileTransferOpcode.FileBegin }
  >["metadata"]["encoding"];
  modifiedAt: string;
  revision?: string;
  chunks: Uint8Array[];
}

type RpcWaitResult<T> = { kind: "ok"; value: T } | { kind: "error"; error: DaemonRpcError };
type GetDaemonConfigResponse = Extract<
  SessionOutboundMessage,
  { type: "daemon.config.get.response" }
>;
type SetDaemonConfigResponse = Extract<
  SessionOutboundMessage,
  { type: "daemon.config.set.response" }
>;
type CorrelatedResponseMessage =
  | Extract<SessionOutboundMessage, { payload: { requestId: string } }>
  | Extract<SessionOutboundMessage, { type: "terminal.list.changed" }>
  | GetDaemonConfigResponse
  | SetDaemonConfigResponse;
type CorrelatedResponseType = CorrelatedResponseMessage["type"];
type CorrelatedResponsePayloads = {
  [Message in CorrelatedResponseMessage as Message["type"]]: Message["payload"];
};
type CorrelatedResponsePayload<TType extends CorrelatedResponseType> =
  CorrelatedResponsePayloads[TType];

export class DaemonConnectionError extends Error {
  constructor(
    message: string,
    readonly code: "DAEMON_CONNECTION_LOST" | "DAEMON_REQUEST_TIMEOUT" = "DAEMON_CONNECTION_LOST",
  ) {
    super(message);
    this.name = "DaemonConnectionError";
  }
}

/** A configuration request may have reached the host despite a lost response. */
export class AgentConfigUncertainError extends Error {
  constructor() {
    super("The configuration result is unknown and may still be applied.");
    this.name = "AgentConfigUncertainError";
  }
}

class DaemonRpcError extends Error {
  readonly requestId: string;
  readonly requestType?: string;
  readonly code?: string;
  readonly eventTypes?: SessionEventSubscription[];

  constructor(params: {
    requestId: string;
    error: string;
    requestType?: string;
    code?: string;
    eventTypes?: SessionEventSubscription[];
  }) {
    const parts = [params.error];
    if (params.requestType) parts.push(`requestType=${params.requestType}`);
    if (params.code) parts.push(`code=${params.code}`);
    super(parts.join(" "));
    this.name = "DaemonRpcError";
    this.requestId = params.requestId;
    this.requestType = params.requestType;
    this.code = params.code;
    this.eventTypes = params.eventTypes;
  }
}

class DaemonProtocolError extends Error {
  readonly requestId: string;
  readonly responseType?: string;
  readonly code = "invalid_response";

  constructor(identity: CorrelatedResponseIdentity) {
    const responseLabel = identity.responseType ?? "unknown response";
    super(`Response validation failed for ${responseLabel}`);
    this.name = "DaemonProtocolError";
    this.requestId = identity.requestId;
    this.responseType = identity.responseType;
  }
}

class PingTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Ping timed out (${timeoutMs}ms)`);
    this.name = "PingTimeoutError";
  }
}

function toTimeoutError(error: unknown, label: string, timeoutMs: number): Error {
  if (error instanceof PingTimeoutError) {
    return new Error(`${label} timed out (${timeoutMs}ms)`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

const DEFAULT_RECONNECT_BASE_DELAY_MS = 1500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30000;
const DEFAULT_SESSION_RPC_TIMEOUT_MS = 60_000;
const PUSH_TOKEN_REVOCATION_TIMEOUT_MS = 2_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_LIVENESS_TIMEOUT_MS = 5000;
const LIVENESS_HEARTBEAT_INTERVAL_MS = 10_000;
const LIVENESS_HEARTBEAT_TIMEOUT_MS = 15_000;
const LIVENESS_FAILURE_RECONNECT_THRESHOLD = 2;

/** Default timeout for waiting for connection before sending queued messages */
const DEFAULT_SEND_QUEUE_TIMEOUT_MS = DEFAULT_SESSION_RPC_TIMEOUT_MS;
const DEFAULT_DICTATION_FINISH_ACCEPT_TIMEOUT_MS = DEFAULT_SESSION_RPC_TIMEOUT_MS;
const DEFAULT_DICTATION_FINISH_FALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_DICTATION_FINISH_TIMEOUT_GRACE_MS = 5000;

function isWaiterTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Timeout waiting for message");
}

function normalizeClientId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function legacyExplorerFileToBytes(file: LegacyFileExplorerFilePayload): FileReadResult {
  let bytes: Uint8Array;
  if (file.encoding === "base64" && file.content) {
    bytes = decodeBase64ToBytes(file.content);
  } else if (file.encoding === "utf-8" && file.content) {
    bytes = new TextEncoder().encode(file.content);
  } else {
    bytes = new Uint8Array();
  }

  return {
    bytes,
    mime: file.mimeType ?? "application/octet-stream",
    size: file.size,
    path: file.path,
    kind: file.kind,
    modifiedAt: file.modifiedAt,
    revision: file.revision,
  };
}

function binaryFileKind(mime: string, encoding: string): FileReadResult["kind"] {
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (encoding === "utf-8" || mime.startsWith("text/") || mime === "application/json") {
    return "text";
  }
  return "binary";
}

function concatByteChunks(chunks: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function hashForLog(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return `h_${Math.abs(hash).toString(16)}`;
}

function toReasonCode(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }
  const normalized = reason.toLowerCase();
  if (normalized.includes("timed out")) {
    return "connect_timeout";
  }
  if (normalized.includes("disposed")) {
    return "disposed";
  }
  if (normalized.includes("client closed")) {
    return "client_closed";
  }
  if (normalized.includes("transport")) {
    return "transport_error";
  }
  if (normalized.includes("failed to connect")) {
    return "connect_failed";
  }
  return "unknown";
}

interface PendingSend {
  message: SessionInboundMessage;
  resolve: () => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
}

interface PingProbe {
  promise: Promise<number>;
  resolve: (value: number) => void;
  reject: (error: Error) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
  startedAt: number;
  // Whether a timeout on this ping should be recorded as a liveness failure. Only the
  // heartbeat sets this; a latency measurement never drives teardown, even when a
  // heartbeat tick shares (dedupes onto) an in-flight measurement ping.
  drivesLivenessFailure: boolean;
}

export class DaemonClient {
  readonly permissionResponses = new PermissionResponses({
    send: (agentId, requestId, response, timeout, options) =>
      this.sendPermissionResponse(
        agentId,
        requestId,
        response,
        timeout,
        options?.requestingAgentId,
      ),
    definitive: (error) => error instanceof DaemonRpcError && error.code !== "timeout",
    failed: (error, unconfirmed) =>
      this.logger.warn(
        {
          outcome: unconfirmed ? "pending_confirmation" : "rejected",
          cause:
            error instanceof DaemonRpcError
              ? error.code
              : error instanceof DaemonConnectionError && error.code === "DAEMON_REQUEST_TIMEOUT"
                ? "request_timeout"
                : "transport_interrupted",
          generation: this.transportGeneration,
        },
        "Permission response outcome",
      ),
    check: async (agentId, requestId) => {
      if (!this.isConnected) return null;
      const snapshot = await this.fetchAgent({ agentId, timeout: 5_000 });
      if (
        !snapshot ||
        snapshot.agent.pendingPermissions.some((request) => request.id === requestId)
      )
        return null;
      const timeline = await this.fetchAgentTimeline(agentId, { limit: 100, timeout: 5_000 });
      for (const { item } of timeline.entries) {
        if (
          item.type !== "tool_call" ||
          item.callId !== requestId ||
          item.name !== "plan_approval" ||
          item.status !== "completed"
        )
          continue;
        const resolution = item.metadata?.resolution;
        if (resolution === "approved" || resolution === "dismissed")
          return {
            agentId,
            requestId,
            resolution: {
              behavior: resolution === "approved" ? ("allow" as const) : ("deny" as const),
            },
          };
      }
      return null;
    },
  });
  private hostStatsInFlight: {
    promise: Promise<import("@ait/protocol/host-monitor").HostSnapshot>;
    includeHistory: boolean;
  } | null = null;
  private restoringSubscriptions = false;
  private readonly recoveryListeners = new Set<() => void>();

  get isRestoringSubscriptions(): boolean {
    return this.restoringSubscriptions;
  }

  subscribeRecoveryStatus(listener: () => void): () => void {
    this.recoveryListeners.add(listener);
    return () => {
      this.recoveryListeners.delete(listener);
    };
  }
  private readonly subscriptionCleanup = new SubscriptionCleanup({
    release: (subscriptionId, timeout) =>
      this.sendCorrelatedSessionRequest({
        message: { type: "subscription.release.request", subscriptionId },
        responseType: "subscription.release.response",
        timeout,
      }),
    retryable: (error) =>
      error instanceof DaemonRpcError
        ? error.code === "resource_exhausted" || error.code === "timeout"
        : error instanceof DaemonConnectionError,
    expired: () => {
      if (!this.transport || !this.isConnected) return;
      this.logger.warn(
        { reason: "cleanup_deadline", generation: this.transportGeneration },
        "Subscription cleanup deadline exceeded",
      );
      this.disposeTransport(1000, "Subscription cleanup deadline exceeded");
      this.scheduleReconnect({
        reason: "Subscription cleanup deadline exceeded",
        reasonCode: "cleanup_deadline",
      });
    },
    completed: (elapsedMs, attempts) =>
      this.logger.info(
        { elapsedMs, attempts, generation: this.transportGeneration },
        "Subscription cleanup completed",
      ),
  });
  private readonly providerSnapshotUpdates = new ProviderSnapshotUpdates({
    active: (message) => this.owned.owns(message),
    fetch: (cwd) => this.requestProvidersSnapshot({ cwd }),
    emit: (message) => this.deliverSessionMessage(message),
    failed: (error) => this.logger.error({ err: error }, "Failed to resolve provider snapshot"),
  });
  private readonly owned = new ConnectionSubscriptions({
    restoring: (active) => {
      this.restoringSubscriptions = active;
      for (const listener of this.recoveryListeners) listener();
    },
    send: (message) =>
      this.sendSessionMessageOrThrow(
        SessionInboundMessageSchema.parse({
          ...message,
          requestId: this.createRequestId(),
        }),
      ),
    release: (subscriptionId) =>
      !this.transport || !this.isConnected
        ? Promise.resolve()
        : this.subscriptionCleanup.release(subscriptionId),
    failed: (error) =>
      this.logger.error(
        {
          err: error,
          serverId: this.lastServerInfoMessage?.serverId,
          serverVersion: this.lastServerInfoMessage?.version,
        },
        "Subscription failed",
      ),
  });
  private transport: DaemonConnection | null = null;
  private transportGeneration = 0;
  private uploadTail: Promise<void> = Promise.resolve();
  private queuedUploadCount = 0;
  private queuedUploadBytes = 0;
  private transportCleanup: Array<() => void> = [];
  private rawMessageListeners: Set<(message: SessionOutboundMessage) => void> = new Set();
  private messageHandlers: Map<
    SessionOutboundMessage["type"],
    Set<(message: SessionOutboundMessage) => void>
  > = new Map();
  private eventListeners: Set<DaemonEventHandler> = new Set();
  private waiters: Set<Waiter<unknown>> = new Set();
  private checkoutStatusInFlight: Map<string, Promise<CheckoutStatusPayload>> = new Map();
  private connectionListeners: Set<(status: ConnectionState) => void> = new Set();
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  private connectStartedAt = 0;
  private pendingGenericTransportErrorTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private shouldReconnect = true;
  private connectPromise: Promise<void> | null = null;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((error: Error) => void) | null = null;
  private lastErrorValue: string | null = null;
  private connectionState: ConnectionState = { status: "idle" };
  private readonly terminalStreams = new TerminalStreamRouter();
  private pendingBinaryFileReads = new Map<string, PendingBinaryFileRead>();
  private activeBinaryFileTransfers = new Map<string, BinaryFileTransferState>();
  private completedBinaryFileReads = new Map<string, FileReadResult>();
  private logger: Logger;
  private pendingSendQueue: PendingSend[] = [];
  private readonly logServerId: string | null;
  private readonly logClientIdHash: string;
  private readonly logGeneration: number | null;
  private lastServerInfoMessage: ServerInfoStatusPayload | null = null;
  private readonly pingProbes = new Map<"shared" | "verification", PingProbe>();
  private connectionVerification: DaemonConnection | null = null;
  private livenessHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLivenessRttMs: number | null = null;
  private consecutiveLivenessFailures = 0;

  constructor(private config: DaemonClientConfig) {
    this.logger = config.logger ?? consoleLogger;
    if (isRelayClientWebSocketUrl(config.url)) {
      throw new Error("Relay connections are no longer supported. Use a direct Ait connection.");
    }
    let parsedUrlForLog: URL | null = null;
    try {
      parsedUrlForLog = new URL(this.config.url);
    } catch {
      parsedUrlForLog = null;
    }
    const parsedServerIdForLog = normalizeClientId(parsedUrlForLog?.searchParams.get("serverId"));
    this.logServerId = parsedServerIdForLog ?? parsedUrlForLog?.host ?? null;
    const resolvedClientId = normalizeClientId(this.config.clientId);
    if (!resolvedClientId) {
      throw new Error("Daemon client requires a non-empty clientId");
    }
    this.config.clientId = resolvedClientId;
    this.logClientIdHash = hashForLog(resolvedClientId);
    this.logGeneration =
      typeof this.config.runtimeGeneration === "number" &&
      Number.isFinite(this.config.runtimeGeneration)
        ? this.config.runtimeGeneration
        : null;
  }

  // ============================================================================
  // Connection
  // ============================================================================

  async connect(): Promise<void> {
    if (this.connectionState.status === "disposed") {
      throw new Error("Daemon client is disposed");
    }
    if (this.connectionState.status === "connected") {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.shouldReconnect = true;
    const connecting = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });
    // Publish the pending attempt before the factory can synchronously settle it.
    this.connectPromise = connecting;
    this.attemptConnect();
    return connecting;
  }

  private attemptConnect(): void {
    if (this.connectionState.status === "disposed") {
      this.rejectConnect(new Error("Daemon client is disposed"));
      return;
    }
    if (!this.shouldReconnect) {
      this.rejectConnect(new Error("Daemon client is closed"));
      return;
    }

    if (this.connectionState.status === "connecting") {
      return;
    }
    // This attempt supersedes any retry the last disconnect scheduled. Left
    // armed, that retry would tear down the connection this attempt opens.
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    const headers: Record<string, string> = {};
    const password = normalizePassword(this.config.password);
    if (password) {
      headers.Authorization = `Bearer ${password}`;
    } else if (this.config.authHeader) {
      headers.Authorization = this.config.authHeader;
    }

    try {
      // Reconnect can overlap with browser close/error delivery ordering.
      // Always dispose previous transport before constructing the next one.
      this.disposeTransport();
      const transportFactory =
        this.config.transportFactory ??
        createWebSocketTransportFactory(this.config.webSocketFactory ?? defaultWebSocketFactory);
      const transportUrl = this.resolveTransportUrlForAttempt();
      const transport = createDaemonConnection(transportFactory, {
        url: transportUrl,
        headers,
        guestScope: this.config.guestScope,
        trace: this.config.trace,
      });
      this.transport = transport;
      this.transportGeneration++;
      this.connectStartedAt = Date.now();
      this.lastServerInfoMessage = null;

      this.updateConnectionState(
        {
          status: "connecting",
          attempt: this.reconnectAttempt,
        },
        { event: "CONNECT_REQUEST" },
      );
      this.resetConnectTimeout();
      const timeoutMs = Math.max(1, this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
      this.connectTimeout = setTimeout(() => {
        if (this.transport !== transport || this.connectionState.status !== "connecting") {
          return;
        }
        this.lastErrorValue = "Connection timed out";
        this.disposeTransport(1000, "Connection timed out");
        this.scheduleReconnect({
          reason: "Connection timed out",
          event: "CONNECT_TIMEOUT",
          reasonCode: "connect_timeout",
        });
      }, timeoutMs);

      this.transportCleanup = [
        transport.onOpen(() => {
          if (this.transport !== transport) return;
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          this.lastErrorValue = null;
          this.sendHelloMessage();
        }),
        transport.onClose((event) => {
          // The SDK connection reports a failure as error then close; one
          // disconnect must schedule one retry, not double the backoff.
          if (this.transport !== transport || this.connectionState.status === "disconnected")
            return;
          this.resetConnectTimeout();
          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          const reason = describeTransportClose(event);
          if (reason) {
            this.lastErrorValue = reason;
          }
          this.scheduleReconnect({
            reason,
            event: "TRANSPORT_CLOSE",
            reasonCode: "transport_closed",
          });
        }),
        transport.onError((event) => {
          if (this.transport !== transport || this.connectionState.status === "disconnected")
            return;
          this.resetConnectTimeout();
          const reason = describeTransportError(event);
          const isGeneric = reason === "Transport error";
          // Browser WebSocket.onerror often provides no useful details and is followed
          // by a close event (often with code 1006). Prefer surfacing the close details
          // instead of immediately disconnecting with a generic "Transport error".
          if (isGeneric) {
            this.lastErrorValue ??= reason;
            if (!this.pendingGenericTransportErrorTimeout) {
              this.pendingGenericTransportErrorTimeout = setTimeout(() => {
                this.pendingGenericTransportErrorTimeout = null;
                if (
                  this.connectionState.status === "connected" ||
                  this.connectionState.status === "connecting"
                ) {
                  this.lastErrorValue = reason;
                  this.scheduleReconnect({
                    reason,
                    event: "TRANSPORT_ERROR",
                    reasonCode: "transport_error",
                  });
                }
              }, 250);
            }
            return;
          }

          if (this.pendingGenericTransportErrorTimeout) {
            clearTimeout(this.pendingGenericTransportErrorTimeout);
            this.pendingGenericTransportErrorTimeout = null;
          }
          this.lastErrorValue = reason;
          this.scheduleReconnect({
            reason,
            event: "TRANSPORT_ERROR",
            reasonCode: "transport_error",
          });
        }),
        transport.onMessage((data, _binary, metrics) => {
          if (this.transport === transport) this.handleProtocolMessage(data, metrics);
        }),
      ];
    } catch (error) {
      this.resetConnectTimeout();
      const message = error instanceof Error ? error.message : "Failed to connect";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "CONNECT_FAILED",
        reasonCode: "connect_failed",
      });
      this.rejectConnect(error instanceof Error ? error : new Error(message));
    }
  }

  private resolveConnect(): void {
    if (this.connectResolve) {
      this.connectResolve();
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  private rejectConnect(error: Error): void {
    if (this.connectReject) {
      this.connectReject(error);
    }
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  async close(): Promise<void> {
    if (this.connectionState.status === "disposed") {
      return;
    }
    this.shouldReconnect = false;
    // Settle an in-flight connect(); no later transport event can resolve it.
    this.rejectConnect(new Error("Daemon client closed"));
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.resetConnectTimeout();
    this.disposeTransport(1000, "Client closed");
    this.providerSnapshotUpdates.clear();
    this.clearWaiters(new Error("Daemon client closed"));
    await this.owned.close();
    this.creations.close();
    this.rejectPendingSendQueue(new Error("Daemon client closed"));
    this.rejectPingProbe(new Error("Daemon client closed"));
    this.terminalStreams.clearSlots();
    this.lastServerInfoMessage = null;
    this.updateConnectionState(
      { status: "disposed" },
      { event: "DISPOSE", reason: "Client closed", reasonCode: "disposed" },
    );
  }

  ensureConnected(options?: { verify?: boolean }): void {
    if (this.connectionState.status === "disposed") {
      return;
    }
    if (!this.shouldReconnect) {
      this.shouldReconnect = true;
    }
    if (this.connectionState.status === "connected") {
      if (options?.verify) this.verifyConnection();
      return;
    }
    if (this.connectionState.status === "connecting") {
      // A pre-suspension handshake can remain pending until the long relay timeout.
      // Explicit recovery retries it immediately, but leaves a fresh attempt alone
      // when focus, app-state and network events arrive together.
      if (!options?.verify || Date.now() - this.connectStartedAt < 3_000) return;
      this.disposeTransport(1000, "Retrying connection after resume");
      this.emitDisconnectedStateForReconnect("Retrying connection after resume", {
        event: "CONNECTION_RECOVERY",
        reasonCode: "connect_timeout",
      });
      this.attemptConnect();
      return;
    }
    if (this.connectPromise) {
      this.attemptConnect();
      return;
    }
    // Fire-and-forget: state listeners report failures, including close() during connect.
    void this.connect().catch(() => undefined);
  }

  private verifyConnection(): void {
    const transport = this.transport;
    if (!transport || this.connectionVerification === transport) return;
    this.connectionVerification = transport;
    // Send a fresh probe with its own deadline, independent of a suspended heartbeat.
    // Raw pongs verify liveness without requiring server-side clock timestamps.
    void this.sendPingAwaitRtt({
      timeoutMs: 3_000,
      drivesLivenessFailure: false,
      kind: "verification",
    })
      .catch((error: unknown) => {
        if (this.transport !== transport || this.connectionState.status !== "connected") return;
        this.disposeTransport(1000, "Connection verification failed");
        this.scheduleReconnect({
          reason: error instanceof Error ? error.message : String(error),
          event: "CONNECTION_VERIFICATION_FAILED",
          reasonCode: "liveness_timeout",
        });
        this.ensureConnected();
      })
      .finally(() => {
        if (this.connectionVerification === transport) this.connectionVerification = null;
      });
  }

  getConnectionState(): ConnectionState {
    return this.connectionState;
  }

  subscribeConnectionStatus(listener: (status: ConnectionState) => void): () => void {
    this.connectionListeners.add(listener);
    listener(this.connectionState);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  get isConnected(): boolean {
    return this.connectionState.status === "connected";
  }

  get isConnecting(): boolean {
    return this.connectionState.status === "connecting";
  }

  get lastError(): string | null {
    return this.lastErrorValue;
  }

  getLastLivenessRttMs(): number | null {
    return this.lastLivenessRttMs;
  }

  // ============================================================================
  // Message Subscription
  // ============================================================================

  subscribe(handler: DaemonEventHandler): () => void {
    this.eventListeners.add(handler);
    return () => {
      this.eventListeners.delete(handler);
    };
  }

  subscribeRawMessages(handler: (message: SessionOutboundMessage) => void): () => void {
    this.rawMessageListeners.add(handler);
    return () => {
      this.rawMessageListeners.delete(handler);
    };
  }

  on<TType extends SessionOutboundMessage["type"]>(
    type: TType,
    handler: (message: Extract<SessionOutboundMessage, { type: TType }>) => void,
  ): () => void;
  on(handler: DaemonEventHandler): () => void;
  on(
    arg1: SessionOutboundMessage["type"] | DaemonEventHandler,
    arg2?: (message: SessionOutboundMessage) => void,
  ): () => void {
    if (typeof arg1 === "function") {
      return this.subscribe(arg1);
    }

    const type = arg1;
    const handler = arg2!;

    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, new Set());
    }
    this.messageHandlers.get(type)!.add(handler);

    return () => {
      const handlers = this.messageHandlers.get(type);
      if (!handlers) {
        return;
      }
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.messageHandlers.delete(type);
      }
    };
  }

  // ============================================================================
  // Core Send Helpers
  // ============================================================================

  private beginTraceSection(name: string, args?: Record<string, string>): boolean {
    const trace = this.config.trace;
    if (!trace?.isEnabled()) {
      return false;
    }
    trace.beginSection(name, args);
    return true;
  }

  private endTraceSection(isOpen: boolean): void {
    if (isOpen) {
      this.config.trace?.endSection();
    }
  }

  private traceInstant(name: string, args?: Record<string, string>): void {
    const isOpen = this.beginTraceSection(name, args);
    this.endTraceSection(isOpen);
  }

  private sendProtocolMessage(message: Payload): void {
    if (!this.transport) throw new DaemonConnectionError("Transport not connected");
    this.traceInstant("paseo.ws.message.outbound", {
      envelopeType: message.type === "hello" ? "hello" : "request",
      messageType: String(message.type),
    });
    const requestId = message.requestId;
    const tracked =
      typeof requestId === "string" &&
      [...this.waiters].some((waiter) => waiter.requestId === requestId);
    this.transport.send(message, { tracked });
  }

  private sendTransportFrame(frame: Uint8Array | ArrayBuffer): void {
    if (!this.transport) {
      throw new DaemonConnectionError("Transport not connected");
    }
    this.transport.send(frame);
  }

  /**
   * Send a session message. For fire-and-forget messages (heartbeats, etc.),
   * failures are suppressed if `suppressSendErrors` is configured.
   * For RPC methods that wait for responses, use `sendSessionMessageOrThrow` instead.
   */
  private sendSessionMessage(message: SessionInboundMessage): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    const payload = SessionInboundMessageSchema.parse(message);
    try {
      this.sendProtocolMessage(payload);
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  private sendBinaryFrame(frame: Uint8Array): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw new Error(`Transport not connected (status: ${this.connectionState.status})`);
    }
    try {
      this.traceInstant("paseo.ws.message.outbound", {
        envelopeType: "binary",
        messageType: "binary",
      });
      this.sendTransportFrame(frame);
    } catch (error) {
      if (this.config.suppressSendErrors) {
        return;
      }
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  /**
   * Send a session message for RPC methods that create waiters.
   * If the connection is still being established ("connecting"), the message
   * is queued and will be sent once connected (or rejected after timeout).
   * This prevents waiters from hanging forever when called during connection.
   */
  private sendSessionMessageOrThrow(message: SessionInboundMessage): Promise<void> {
    const status = this.connectionState.status;

    // If connected, send immediately
    if (this.transport && status === "connected") {
      const payload = SessionInboundMessageSchema.parse(message);
      this.sendProtocolMessage(payload);
      return Promise.resolve();
    }

    // If connecting, queue the message to be sent once connected
    if (status === "connecting") {
      return new Promise((resolve, reject) => {
        const timeoutHandle = setTimeout(() => {
          // Remove from queue
          const idx = this.pendingSendQueue.findIndex((p) => p.resolve === resolve);
          if (idx !== -1) {
            this.pendingSendQueue.splice(idx, 1);
          }
          reject(
            new DaemonConnectionError(
              "Timed out waiting for connection to send message",
              "DAEMON_REQUEST_TIMEOUT",
            ),
          );
        }, DEFAULT_SEND_QUEUE_TIMEOUT_MS);

        this.pendingSendQueue.push({ message, resolve, reject, timeoutHandle });
      });
    }

    // Not connected and not connecting - fail immediately
    return Promise.reject(new DaemonConnectionError(`Transport not connected (status: ${status})`));
  }

  /**
   * Flush pending send queue - called when connection is established.
   */
  private flushPendingSendQueue(): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      try {
        if (this.transport && this.connectionState.status === "connected") {
          const payload = SessionInboundMessageSchema.parse(pending.message);
          this.sendProtocolMessage(payload);
          pending.resolve();
        } else {
          pending.reject(new DaemonConnectionError("Connection lost before message could be sent"));
        }
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /**
   * Reject all pending sends - called when connection fails or is closed.
   */
  private rejectPendingSendQueue(error: Error): void {
    const queue = this.pendingSendQueue;
    this.pendingSendQueue = [];

    for (const pending of queue) {
      clearTimeout(pending.timeoutHandle);
      pending.reject(error);
    }
  }

  private async sendRequest<T>(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    select: (msg: SessionOutboundMessage) => T | null;
    options?: { skipQueue?: boolean };
  }): Promise<T> {
    const wire = this.owned.prepareRequest(params.message);
    const timeout = params.timeout ?? DEFAULT_SESSION_RPC_TIMEOUT_MS;
    const { promise, cancel } = this.waitForWithCancel<RpcWaitResult<T>>(
      (msg) => {
        if (msg.type === "rpc_error" && msg.payload.requestId === params.requestId) {
          return {
            kind: "error",
            error: new DaemonRpcError({
              requestId: msg.payload.requestId,
              error: msg.payload.error,
              requestType: msg.payload.requestType ?? params.message.type,
              code: msg.payload.code,
              eventTypes:
                params.message.type === "session.events.set_subscription.request"
                  ? params.message.events
                  : undefined,
            }),
          };
        }
        const value = params.select(wire.receive(msg));
        if (value === null) {
          return null;
        }
        return { kind: "ok", value };
      },
      timeout,
      { ...params.options, requestId: params.requestId },
    );

    try {
      await this.sendSessionMessageOrThrow(wire.message);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      cancel(err);
      void promise.catch(() => undefined);
      throw err;
    }

    const result = await promise;
    if (result.kind === "error") throw result.error;
    return result.value;
  }

  private async sendCorrelatedRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId: string;
    message: SessionInboundMessage;
    timeout?: number;
    responseType: TResponseType;
    options?: { skipQueue?: boolean };
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    return this.sendRequest({
      requestId: params.requestId,
      message: params.message,
      timeout: params.timeout,
      options: params.options,
      select: (msg) => {
        const correlated = msg as CorrelatedResponseMessage;
        if (correlated.type !== params.responseType) {
          return null;
        }
        const payload = correlated.payload as unknown as CorrelatedResponsePayload<TResponseType>;
        if (payload.requestId !== params.requestId) {
          return null;
        }
        if (!params.selectPayload) {
          return payload as TResult;
        }
        return params.selectPayload(payload);
      },
    });
  }

  private sendCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId?: string;
    message: { type: SessionInboundMessage["type"] } & Record<string, unknown>;
    responseType: TResponseType;
    timeout?: number;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    const resolvedRequestId = this.createRequestId(params.requestId);
    const message = SessionInboundMessageSchema.parse({
      ...params.message,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: params.responseType,
      timeout: params.timeout,
      options: { skipQueue: true },
      ...(params.selectPayload ? { selectPayload: params.selectPayload } : {}),
    });
  }

  private sendNamespacedCorrelatedSessionRequest<
    TResponseType extends CorrelatedResponseType,
    TResult = CorrelatedResponsePayload<TResponseType>,
  >(params: {
    requestId?: string;
    message: { type: Extract<SessionInboundMessage["type"], `${string}.request`> } & Record<
      string,
      unknown
    >;
    timeout?: number;
    selectPayload?: (payload: CorrelatedResponsePayload<TResponseType>) => TResult | null;
  }): Promise<TResult> {
    const responseType = params.message.type.replace(/\.request$/, ".response") as TResponseType;
    return this.sendCorrelatedSessionRequest({
      ...params,
      responseType,
    });
  }

  private sendSessionMessageStrict(message: SessionInboundMessage): void {
    if (!this.transport || this.connectionState.status !== "connected") {
      throw new DaemonConnectionError("Transport not connected");
    }
    const payload = SessionInboundMessageSchema.parse(message);
    try {
      this.sendProtocolMessage(payload);
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  async clearAgentAttention(agentId: string | string[]): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.attention.clear.request",
      agentId,
      requestId,
    });
    await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "clear_agent_attention_response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async clearWorkspaceAttention(workspaceId: string | string[]): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "workspace.clear_attention.request",
      workspaceId,
      requestId,
    });
    const response = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "workspace.clear_attention.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!response.success) {
      throw new Error(response.error ?? "Failed to clear workspace attention");
    }
  }

  async markWorkspaceUnread(workspaceId: string, requestId?: string): Promise<void> {
    const response =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.mark_unread.response">({
        requestId,
        message: {
          type: "workspace.mark_unread.request",
          workspaceId,
        },
      });
    if (!response.success) {
      throw new Error(response.error ?? "Failed to mark workspace unread");
    }
  }

  sendHeartbeat(params: {
    deviceType: "web" | "mobile";
    focusedAgentId: string | null;
    focusedTerminalId: string | null;
    lastActivityAt: string;
    appVisible: boolean;
    appVisibilityChangedAt?: string;
  }): void {
    this.sendSessionMessage({
      type: "session.heartbeat",
      deviceType: params.deviceType,
      focusedAgentId: params.focusedAgentId,
      focusedTerminalId: params.focusedTerminalId,
      lastActivityAt: params.lastActivityAt,
      appVisible: params.appVisible,
      appVisibilityChangedAt: params.appVisibilityChangedAt,
    });
  }

  registerPushToken(token: string): void {
    this.sendSessionMessage({
      type: "push.register",
      token,
    });
  }

  async unregisterPushToken(token: string): Promise<void> {
    const requestId = this.createRequestId();
    await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "push.unregister.request", token, requestId },
      responseType: "push.unregister.response",
      timeout: PUSH_TOKEN_REVOCATION_TIMEOUT_MS,
    });
  }

  async ping(params?: { requestId?: string; timeoutMs?: number }): Promise<{
    requestId: string;
    clientSentAt: number;
    serverReceivedAt: number;
    serverSentAt: number;
    rttMs: number;
  }> {
    const requestId =
      params?.requestId ?? `ping-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const clientSentAt = Date.now();

    const payload = await this.sendRequest({
      requestId,
      message: { type: "connection.ping", requestId, clientSentAt },
      timeout: params?.timeoutMs ?? 5000,
      select: (msg) => {
        if (msg.type !== "connection.pong") return null;
        if (msg.payload.requestId !== requestId) return null;
        if (typeof msg.payload.serverReceivedAt !== "number") return null;
        if (typeof msg.payload.serverSentAt !== "number") return null;
        return msg.payload;
      },
    });

    return {
      requestId,
      clientSentAt,
      serverReceivedAt: payload.serverReceivedAt,
      serverSentAt: payload.serverSentAt,
      rttMs: Date.now() - clientSentAt,
    };
  }

  measureLatency(params?: { timeoutMs?: number }): Promise<number> {
    const timeoutMs = Math.max(1, params?.timeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS);
    return this.sendPingAwaitRtt({ timeoutMs, drivesLivenessFailure: false }).catch((error) => {
      throw toTimeoutError(error, "Latency measurement", timeoutMs);
    });
  }

  private async livenessPing(params?: { timeoutMs?: number }): Promise<number> {
    const timeoutMs = Math.max(1, params?.timeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS);
    try {
      const rttMs = await this.sendPingAwaitRtt({ timeoutMs, drivesLivenessFailure: true });
      this.lastLivenessRttMs = rttMs;
      return rttMs;
    } catch (error) {
      throw toTimeoutError(error, "Liveness check", timeoutMs);
    }
  }

  private sendPingAwaitRtt(params: {
    timeoutMs: number;
    drivesLivenessFailure: boolean;
    kind?: "shared" | "verification";
  }): Promise<number> {
    if (this.connectionState.status !== "connected" || !this.transport) {
      return Promise.reject(
        new Error(`Transport not connected (status: ${this.connectionState.status})`),
      );
    }

    const kind = params.kind ?? "shared";
    const pending = this.pingProbes.get(kind);
    if (pending) {
      return pending.promise;
    }

    const startedAt = perfNow();
    const timeoutMs = params.timeoutMs;
    const transport = this.transport;
    let recoveryAttempted = false;
    let resolveProbe: ((value: number) => void) | null = null;
    let rejectProbe: ((error: Error) => void) | null = null;
    const promise = new Promise<number>((resolve, reject) => {
      resolveProbe = resolve;
      rejectProbe = reject;
    });
    const fail = (error: Error) => {
      if (this.pingProbes.get(kind) !== probe) return;
      this.pingProbes.delete(kind);
      clearTimeout(probe.timeoutHandle);
      probe.reject(error);
      if (probe.drivesLivenessFailure) {
        this.recordLivenessFailure(toTimeoutError(error, "Liveness check", timeoutMs));
      }
    };
    const expire = async () => {
      if (this.pingProbes.get(kind) !== probe) return;
      if (
        !recoveryAttempted &&
        (probe.drivesLivenessFailure || kind === "verification") &&
        transport.recoverLiveness
      ) {
        recoveryAttempted = true;
        let recovered = false;
        try {
          recovered = await transport.recoverLiveness();
        } catch {
          // Recovery failures retain the original probe timeout semantics.
        }
        // A replayed pong or a closed/replaced transport may already have settled it.
        if (this.pingProbes.get(kind) !== probe) return;
        if (recovered) {
          probe.startedAt = perfNow();
          probe.timeoutHandle = setTimeout(() => void expire(), timeoutMs);
          try {
            this.sendProtocolMessage({ type: "connection.ping" });
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
          }
          return;
        }
      }
      fail(new PingTimeoutError(timeoutMs));
    };
    const probe: PingProbe = {
      promise,
      resolve: (value) => resolveProbe?.(value),
      reject: (error) => rejectProbe?.(error),
      timeoutHandle: setTimeout(() => void expire(), timeoutMs),
      startedAt,
      drivesLivenessFailure: params.drivesLivenessFailure,
    };
    this.pingProbes.set(kind, probe);

    try {
      this.sendProtocolMessage({ type: "connection.ping" });
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }

    return promise;
  }

  private startLivenessHeartbeat(): void {
    this.stopLivenessHeartbeat();
    this.lastLivenessRttMs = null;
    this.scheduleNextLivenessHeartbeat();
  }

  private stopLivenessHeartbeat(): void {
    if (!this.livenessHeartbeatTimer) {
      return;
    }
    clearTimeout(this.livenessHeartbeatTimer);
    this.livenessHeartbeatTimer = null;
  }

  private scheduleNextLivenessHeartbeat(): void {
    if (this.connectionState.status !== "connected" || this.livenessHeartbeatTimer) {
      return;
    }
    this.livenessHeartbeatTimer = setTimeout(() => {
      this.livenessHeartbeatTimer = null;
      this.livenessPing({ timeoutMs: LIVENESS_HEARTBEAT_TIMEOUT_MS })
        .catch(() => {})
        .finally(() => {
          this.scheduleNextLivenessHeartbeat();
        });
    }, LIVENESS_HEARTBEAT_INTERVAL_MS);
  }

  // ============================================================================
  // Agent RPCs (requestId-correlated)
  // ============================================================================

  private observe<T extends CorrelatedResponseType>(
    responseType: T,
    message: ObservationRequest | (() => ObservationRequest),
    options?: { requestId?: string; timeout?: number; signal?: AbortSignal },
  ): OwnedSubscription<CorrelatedResponsePayload<T>> {
    let resetSource = false;
    return this.owned.observeRequest<CorrelatedResponsePayload<T>>(
      message,
      async (query, accept) => {
        resetSource = false;
        const requestId = this.createRequestId(options?.requestId);
        const request = SessionInboundMessageSchema.parse({ ...query, requestId });
        try {
          return await this.sendCorrelatedRequest<T, CorrelatedResponsePayload<T>>({
            message: request,
            responseType,
            requestId,
            timeout: options?.timeout,
            options: { skipQueue: true },
            selectPayload: (payload): CorrelatedResponsePayload<T> | null => {
              if ("error" in payload && typeof payload.error === "string")
                throw new DaemonRpcError({
                  requestId: payload.requestId,
                  requestType: query.type,
                  error: payload.error,
                });
              accept(payload);
              return payload;
            },
          });
        } catch (error) {
          resetSource = !(error instanceof DaemonRpcError) && this.isConnected;
          throw error;
        }
      },
      options?.signal,
      () => {
        // Reject and release this handle before closing a source with an unknown bootstrap outcome.
        // Closing first would classify the failure as a reconnect and replay the failed request.
        if (resetSource) {
          this.disposeTransport(1000, "Subscription request failed");
          this.scheduleReconnect({ reason: "Subscription request failed" });
        }
      },
    );
  }

  registerBrowserHost(
    registration: Omit<
      Extract<SessionInboundMessage, { type: "browser.host.register.request" }>,
      "type" | "requestId"
    >,
    options?: { signal?: AbortSignal },
  ): OwnedSubscription<CorrelatedResponsePayload<"browser.host.register.response">> {
    return this.observe(
      "browser.host.register.response",
      { type: "browser.host.register.request", ...registration },
      options,
    );
  }

  /**
   * supportedOnly filters against each handshake, including reconnects.
   * A factory can choose streams from each fresh handshake before that filtering.
   * Hosts without an event catalog retain the requested set; filtering is opt-in.
   */
  observeEvents(
    events:
      | SessionEventSubscription[]
      | ((info: ServerInfoStatusPayload | null) => SessionEventSubscription[]),
    options?: { signal?: AbortSignal; notifications?: boolean; supportedOnly?: boolean },
  ): OwnedSubscription<CorrelatedResponsePayload<"session.events.set_subscription.response">> {
    return this.observe(
      "session.events.set_subscription.response",
      () => {
        const supported = options?.supportedOnly
          ? this.lastServerInfoMessage?.sessionEventTypes
          : undefined;
        const requested =
          typeof events === "function" ? events(this.lastServerInfoMessage) : events;
        return {
          type: "session.events.set_subscription.request",
          events: supported ? requested.filter((event) => supported.includes(event)) : requested,
          notifications: options?.notifications,
        };
      },
      options,
    );
  }

  observeAgents(
    options: Omit<FetchAgentsOptions, "subscribe"> = {},
  ): OwnedSubscription<FetchAgentsPayload> {
    const { signal, requestId, timeout, ...query } = options;
    return this.observe(
      "agent.list.response",
      () => ({
        ...query,
        ...(query.includeObserved !== undefined
          ? { includeObserved: query.includeObserved }
          : this.lastServerInfoMessage?.features?.unifiedSubagentAgents === true
            ? { includeObserved: true }
            : {}),
        type: "agent.list.request",
        subscribe: {},
      }),
      { signal, requestId, timeout },
    );
  }

  observeWorkspaces(
    options: Omit<FetchWorkspacesOptions, "subscribe"> = {},
  ): OwnedSubscription<FetchWorkspacesPayload> {
    const { signal, requestId, ...query } = options;
    return this.observe(
      "workspace.list.response",
      { ...query, type: "workspace.list.request", subscribe: {} },
      { signal, requestId },
    );
  }

  fetchAgents(
    options: FetchAgentsOptions & { subscribe: {} },
  ): Promise<FetchAgentsPayload & { subscription: OwnedSubscription<FetchAgentsPayload> }>;
  fetchAgents(options?: FetchAgentsOptions): Promise<FetchAgentsPayload>;
  async fetchAgents(
    options?: FetchAgentsOptions,
  ): Promise<FetchAgentsPayload & { subscription?: OwnedSubscription<FetchAgentsPayload> }> {
    if (options?.subscribe) {
      if (options.subscribe.subscriptionId !== undefined)
        throw new Error("Subscription IDs are assigned by the host");
      const subscription = this.observeAgents(options);
      return { ...(await subscription.ready), subscription };
    }
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.list.request",
      requestId: resolvedRequestId,
      ...(options?.includeObserved !== undefined
        ? { includeObserved: options.includeObserved }
        : this.lastServerInfoMessage?.features?.unifiedSubagentAgents === true
          ? { includeObserved: true }
          : {}),
      ...(options?.scope ? { scope: options.scope } : {}),
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
      ...(options?.subscribe ? { subscribe: options.subscribe } : {}),
      ...(options?.sync ? { sync: options.sync } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.list.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchAgentHistory(options?: FetchAgentHistoryOptions): Promise<FetchAgentHistoryPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.history.get.request",
      requestId: resolvedRequestId,
      ...(options?.includeObserved !== undefined
        ? { includeObserved: options.includeObserved }
        : this.lastServerInfoMessage?.features?.unifiedSubagentAgents === true
          ? { includeObserved: true }
          : {}),
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.search ? { search: options.search } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.history.get.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async fetchRecentProviderSessions(
    options?: FetchRecentProviderSessionsOptions,
  ): Promise<FetchRecentProviderSessionsPayload> {
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "provider.sessions.recent.list.request",
      requestId: resolvedRequestId,
      ...(options?.cwd ? { cwd: options.cwd } : {}),
      ...(options?.providers ? { providers: options.providers } : {}),
      ...(options?.since ? { since: options.since } : {}),
      ...(options?.limit ? { limit: options.limit } : {}),
      ...(options?.query !== undefined ? { query: options.query } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "provider.sessions.recent.list.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  /**
   * Read one bounded page of a native session's history without importing or activating it.
   * The host validates native identity; `cursor` must be echoed verbatim from an earlier page.
   */
  async fetchProviderSessionPreview(
    options: FetchProviderSessionPreviewOptions,
  ): Promise<FetchProviderSessionPreviewPayload> {
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "provider.sessions.preview.get.request",
      requestId: resolvedRequestId,
      providerId: options.providerId,
      providerHandleId: options.providerHandleId,
      cwd: options.cwd,
      ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "provider.sessions.preview.get.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  fetchWorkspaces(
    options: FetchWorkspacesOptions & { subscribe: {} },
  ): Promise<FetchWorkspacesPayload & { subscription: OwnedSubscription<FetchWorkspacesPayload> }>;
  fetchWorkspaces(options?: FetchWorkspacesOptions): Promise<FetchWorkspacesPayload>;
  async fetchWorkspaces(
    options?: FetchWorkspacesOptions,
  ): Promise<
    FetchWorkspacesPayload & { subscription?: OwnedSubscription<FetchWorkspacesPayload> }
  > {
    if (options?.subscribe) {
      if (options.subscribe.subscriptionId !== undefined)
        throw new Error("Subscription IDs are assigned by the host");
      const subscription = this.observeWorkspaces(options);
      return { ...(await subscription.ready), subscription };
    }
    const resolvedRequestId = this.createRequestId(options?.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "workspace.list.request",
      requestId: resolvedRequestId,
      ...(options?.filter ? { filter: options.filter } : {}),
      ...(options?.sort ? { sort: options.sort } : {}),
      ...(options?.page ? { page: options.page } : {}),
      ...(options?.subscribe ? { subscribe: options.subscribe } : {}),
      ...(options?.sync ? { sync: options.sync } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "workspace.list.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async getWorkspace(
    workspaceId: string,
  ): Promise<Extract<SessionOutboundMessage, { type: "workspace.get.response" }>["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.get.response">({
      message: { type: "workspace.get.request", workspaceId },
    });
  }

  /**
   * Read the workspace's shared notepad, a Markdown file the host keeps outside the checkout and
   * creates on first read. Open it with the file methods: `directory` is the `cwd`.
   */
  getWorkspaceNotepad(workspaceId: string): Promise<WorkspaceNotepadPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.notepad.get.response">({
      message: { type: "workspace.notepad.get.request", workspaceId },
    });
  }

  /**
   * Write to the notepad without opening its file. `append` adds a signed block at the end;
   * `replace` (the default) sets the whole text and needs `expected`, the revision last read,
   * unless the notepad is empty. A write the host refuses resolves with `accepted: false` and
   * the current revision.
   */
  writeWorkspaceNotepad(options: {
    workspaceId: string;
    text: string;
    mode?: "replace" | "append";
    expected?: string;
  }): Promise<WorkspaceNotepadWritePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.notepad.write.response">({
      message: {
        type: "workspace.notepad.write.request",
        workspaceId: options.workspaceId,
        text: options.text,
        ...(options.mode ? { mode: options.mode } : {}),
        ...(options.expected ? { expected: options.expected } : {}),
      },
    });
  }

  /**
   * Read the host's current or last scan of how much disk each Workspace's directory uses.
   * Nothing is measured by reading: `state` is `idle` until `scanWorkspaceStorage` is called.
   */
  getWorkspaceStorage(): Promise<WorkspaceStoragePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.storage.get.response">({
      message: { type: "workspace.storage.get.request" },
    });
  }

  /**
   * Start measuring every unarchived Workspace's directory, unless a scan is already running.
   * Resolves at once with the running scan; poll `getWorkspaceStorage` until `state` is
   * `complete`.
   */
  scanWorkspaceStorage(): Promise<WorkspaceStoragePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.storage.scan.response">({
      message: { type: "workspace.storage.scan.request" },
    });
  }

  /**
   * Save the workspaces of one shared storage pool (or of every pool when `pool` is omitted), take
   * the idle ones offline, compact, and bring them back.
   */
  compactWorkspaceStorage(
    options: { pool?: string } = {},
  ): Promise<WorkspaceStorageCompactPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.storage.compact.response">({
      message: {
        type: "workspace.storage.compact.request",
        ...(options.pool ? { pool: options.pool } : {}),
      },
    });
  }

  /**
   * Check the health of one shared storage pool, or of every pool when `pool` is omitted.
   */
  doctorWorkspaceStorage(options: { pool?: string } = {}): Promise<WorkspaceStorageDoctorPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.storage.doctor.response">({
      message: {
        type: "workspace.storage.doctor.request",
        ...(options.pool ? { pool: options.pool } : {}),
      },
    });
  }

  listWorkspaceLabels(
    options: {
      sync?: { generation: string; afterSeq: number };
      requestId?: string;
    } = {},
  ): Promise<WorkspaceLabelListPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "workspace.label.list.request",
        ...(options.sync ? { sync: options.sync } : {}),
      },
    });
  }

  observeWorkspaceLabels(options?: {
    signal?: AbortSignal;
  }): OwnedSubscription<WorkspaceLabelListPayload> {
    return this.observe(
      "workspace.label.list.response",
      { type: "workspace.label.list.request", subscribe: {} },
      options,
    );
  }

  setWorkspaceLabel(options: {
    workspaceId: string;
    label: Extract<
      SessionInboundMessage,
      { type: "workspace.label.assignment.set.request" }
    >["label"];
    assigned: boolean;
    requestId?: string;
  }): Promise<WorkspaceLabelAssignmentPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "workspace.label.assignment.set.request",
        workspaceId: options.workspaceId,
        label: options.label,
        assigned: options.assigned,
      },
    });
  }

  updateWorkspaceLabel(options: {
    name: string;
    newName?: string;
    color?: Extract<SessionInboundMessage, { type: "workspace.label.update.request" }>["color"];
    requestId?: string;
  }): Promise<WorkspaceLabelUpdatePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.label.update.response">({
      requestId: options.requestId,
      message: {
        type: "workspace.label.update.request",
        name: options.name,
        ...(options.newName === undefined ? {} : { newName: options.newName }),
        ...(options.color === undefined ? {} : { color: options.color }),
      },
    });
  }

  deleteWorkspaceLabel(options: {
    name: string;
    requestId?: string;
  }): Promise<WorkspaceLabelDeletePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.label.delete.response">({
      requestId: options.requestId,
      message: { type: "workspace.label.delete.request", name: options.name },
    });
  }

  inspectWorkspaceLabelDelete(options: {
    name: string;
    requestId?: string;
  }): Promise<WorkspaceLabelDeleteInspectPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.label.delete.inspect.response">({
      requestId: options.requestId,
      message: {
        type: "workspace.label.delete.inspect.request",
        name: options.name,
      },
    });
  }

  async listProjects(options?: string | ProjectListOptions): Promise<ProjectListPayload> {
    const requestId = typeof options === "string" ? options : options?.requestId;
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "project.list.request",
      requestId: resolvedRequestId,
      ...(typeof options === "object" && options.sync ? { sync: options.sync } : {}),
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "project.list.response") return null;
        if (msg.payload.requestId !== resolvedRequestId) return null;
        return msg.payload;
      },
    });
  }

  submitSharedTask(input: {
    prompt: string;
    provider: "codex" | "claude";
    workspaceId?: string;
  }): Promise<{ id: string }> {
    return this.sendNamespacedCorrelatedSessionRequest({
      message: { type: "share.task.submit.request", ...input },
    });
  }

  listSharedTasks(): Promise<{
    tasks: { id: string; title: string; status: string; createdAt?: string }[];
  }> {
    return this.sendNamespacedCorrelatedSessionRequest({
      message: { type: "share.task.list.request" },
    });
  }

  listAccessRules(): Promise<{ rules: AccessRule[]; recentDenials?: RecentDenial[] }> {
    return this.sendNamespacedCorrelatedSessionRequest({ message: { type: "rules.list.request" } });
  }

  setAccessRules(
    rules: AccessRule[],
  ): Promise<{ rules: AccessRule[]; recentDenials?: RecentDenial[] }> {
    return this.sendNamespacedCorrelatedSessionRequest({
      message: { type: "rules.set.request", rules },
    });
  }

  listShares(): Promise<ShareListResponse["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest({
      message: { type: "share.list.request" },
    });
  }

  setShare(input: {
    permission?: ShareGrant;
    requiredDeviceId?: string | null;
    resourceKind: ShareResourceKind;
    resourceKey: string;
    groupId?: string;
    audience?: ShareAudience;
    recipients?: string[];
    displayName?: string;
    projectName?: string;
  }): Promise<ShareSetResponse["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest({
      message: {
        type: "share.set.request",
        resourceKind: input.resourceKind,
        resourceKey: input.resourceKey,
        ...(input.groupId === undefined ? {} : { groupId: input.groupId }),
        permission: input.permission ?? "viewer",
        ...(input.requiredDeviceId === undefined
          ? {}
          : { requiredDeviceId: input.requiredDeviceId }),
        audience: input.audience ?? "group",
        recipients: input.recipients ?? [],
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.projectName ? { projectName: input.projectName } : {}),
      },
    });
  }

  removeShare(input: {
    resourceKind: ShareResourceKind;
    resourceKey: string;
    groupId?: string;
  }): Promise<ShareRemoveResponse["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest({
      message: { type: "share.remove.request", ...input },
    });
  }

  async openProject(cwd: string, requestId?: string): Promise<OpenProjectPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.open.request",
        cwd,
      },
      responseType: "workspace.open.response",
    });
  }

  async addProject(cwd: string, requestId?: string): Promise<ProjectAddPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "project.add.request",
        cwd,
      },
      responseType: "project.add.response",
    });
  }

  async createProjectDirectory(
    input: { parentPath: string; name: string },
    requestId?: string,
  ): Promise<ProjectCreateDirectoryPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"project.create_directory.response">({
      requestId,
      message: {
        type: "project.create_directory.request",
        parentPath: input.parentPath,
        name: input.name,
      },
    });
  }

  async searchGithubRepositories(
    input: { query: string; limit?: number },
    requestId?: string,
  ): Promise<WorkspaceGithubSearchRepositoriesPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.github.search_repositories.response">(
      {
        requestId,
        message: {
          type: "workspace.github.search_repositories.request",
          query: input.query,
          limit: input.limit,
        },
      },
    );
  }

  async cloneGithubProject(
    input: {
      repo: string;
      targetDirectory: string;
      cloneProtocol?: ProjectGithubCloneProtocol;
      progress?: boolean;
    },
    requestId?: string,
  ): Promise<ProjectGithubClonePayload> {
    const message = {
      type: "project.github.clone.request",
      repo: input.repo,
      targetDirectory: input.targetDirectory,
      ...(input.cloneProtocol ? { cloneProtocol: input.cloneProtocol } : {}),
      ...(input.progress ? { progress: true } : {}),
    } as const;
    return this.sendNamespacedCorrelatedSessionRequest<"project.github.clone.response">({
      requestId,
      message,
      timeout: PROJECT_GITHUB_CLONE_TIMEOUT_MS,
    });
  }

  async startWorkspaceScript(
    workspaceId: string,
    scriptName: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.script.start.response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.script.start.request",
        workspaceId,
        scriptName,
      },
      responseType: "workspace.script.start.response",
    });
  }

  async stopWorkspaceScript(
    workspaceId: string,
    scriptName: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.script.stop.response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.script.stop.request",
        workspaceId,
        scriptName,
      },
      responseType: "workspace.script.stop.response",
    });
  }

  async listWorkspaceScripts(
    workspaceId: string,
    requestId?: string,
  ): Promise<
    Extract<SessionOutboundMessage, { type: "workspace.script.list.response" }>["payload"]
  > {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "workspace.script.list.request", workspaceId },
      responseType: "workspace.script.list.response",
    });
  }

  async archiveWorkspace(
    workspaceId: string,
    requestId?: string,
  ): Promise<ArchiveWorkspacePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.archive.request",
        workspaceId,
      },
      responseType: "workspace.archive.response",
    });
  }

  async fetchWorkspaceSetupStatus(
    workspaceId: string,
    requestId?: string,
  ): Promise<WorkspaceSetupStatusPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.setup.status.request",
        workspaceId,
      },
      responseType: "workspace.setup.status.response",
    });
  }

  /** Own setup details only while the caller observes this Workspace. Re-established on reconnect. */
  observeWorkspaceSetup(workspaceId: string, options?: { signal?: AbortSignal }) {
    return this.observe(
      "workspace.setup.subscribe.response",
      { type: "workspace.setup.subscribe.request", workspaceId },
      options,
    );
  }

  async fetchWorkspaceSetupSummary(workspaceId: string) {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.setup.summary.response">({
      message: { type: "workspace.setup.summary.request", workspaceId },
    });
  }

  async runWorkspaceSetup(
    workspaceId: string,
    requestId?: string,
  ): Promise<Extract<SessionOutboundMessage, { type: "workspace.setup.run.response" }>["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.setup.run.response">({
      requestId,
      message: { type: "workspace.setup.run.request", workspaceId },
    });
  }

  /** Create one persisted-timeline download; failures never regenerate an artifact. */
  async exportAgentTimeline(
    agentId: string,
    options: AgentTimelineExportOptions,
  ): Promise<AgentTimelineExportResult> {
    if (this.lastServerInfoMessage?.features?.agentTimelineExport !== true) {
      throw Object.assign(new Error("Agent timeline export is unavailable on this host"), {
        code: "unsupported_capability",
      });
    }
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "agent.timeline.export.request",
        agentId,
        format: options.format,
        scope: options.scope,
      },
      responseType: "agent.timeline.export.response",
      selectPayload: (payload) => AgentTimelineExportResultSchema.parse(payload),
    });
  }

  /** Release an unused export token without creating a replacement artifact. */
  async cancelAgentTimelineExport(
    agentId: string,
    token: string,
  ): Promise<AgentTimelineExportCancelResult> {
    if (this.lastServerInfoMessage?.features?.agentTimelineExport !== true) {
      throw Object.assign(new Error("Agent timeline export is unavailable on this host"), {
        code: "unsupported_capability",
      });
    }
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.timeline.export.cancel.request", agentId, token },
      responseType: "agent.timeline.export.cancel.response",
      selectPayload: (payload) => AgentTimelineExportCancelResultSchema.parse(payload),
    });
  }
  async fetchAgent(options: FetchAgentOptions): Promise<FetchAgentResult | null>;
  async fetchAgent(agentId: string, requestId?: string): Promise<FetchAgentResult | null>;
  async fetchAgent(
    agentId: string,
    options?: LegacyFetchAgentOptions,
  ): Promise<FetchAgentResult | null>;
  async fetchAgent(
    input: FetchAgentOptions | string,
    legacyOptions?: LegacyFetchAgentOptions | string,
  ): Promise<FetchAgentResult | null> {
    const options = normalizeFetchAgentOptions(input, legacyOptions);
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.get.request",
      requestId: resolvedRequestId,
      agentId: options.agentId,
    });
    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.get.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.agent) {
      return null;
    }
    return { agent: payload.agent, project: payload.project ?? null };
  }

  // ============================================================================
  // Agent Lifecycle
  // ============================================================================

  private readonly creations = new CreationClient({
    supports: (feature) => this.lastServerInfoMessage?.features?.[feature] === true,
    requestId: () => this.createRequestId(),
    request: (kind, input) =>
      kind === "workspace"
        ? this.sendCorrelatedSessionRequest({
            requestId: input.requestId as string | undefined,
            message: { ...input, type: "workspace.create.request" },
            responseType: "workspace.create.response",
            timeout: 0,
          })
        : this.sendCorrelatedSessionRequest({
            requestId: input.requestId as string | undefined,
            message: { ...input, type: "agent.create.request" },
            responseType: "agent.create.response",
            timeout: 0,
          }),
    observe: (kind, idempotencyKey, next, error) => {
      const observation = this.observe("creation.subscribe.response", {
        type: "creation.subscribe.request",
        kind,
        idempotencyKey,
      });
      observation.subscribe({
        snapshot: (result) => next(result.snapshot),
        update: (message) => {
          if (message.type === "workspace.create.update" || message.type === "agent.create.update")
            next(message.payload);
        },
        error,
      });
      return () => {
        void observation.release().catch(error);
      };
    },
    legacyAgent: (input) => this.createLegacyAgent(input),
    legacyWorkspace: (input) => this.createLegacyWorkspace(input, input.requestId),
  });

  async createAgent(options: CreateAgentRequestOptions): Promise<AgentSnapshotPayload> {
    if (options.modelPreset) this.requireModelPresetSelectionSupport();
    const result = await this.creations.createAgent({
      ...options,
      config: resolveAgentConfig(options),
    });
    if (result.error || !result.agent) throw new Error(result.error ?? "Agent creation failed");
    return result.agent;
  }

  private async createLegacyAgent(
    options: CreateAgentRequestOptions,
  ): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId(options.requestId);
    const config = resolveAgentConfig(options);

    const message = SessionInboundMessageSchema.parse({
      type: "agent.create.request",
      requestId,
      config,
      ...(options.modelPreset ? { modelPreset: options.modelPreset } : {}),
      ...(options.env ? { env: options.env } : {}),
      ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      ...(options.callerAgentId !== undefined ? { callerAgentId: options.callerAgentId } : {}),
      ...(options.initialPrompt ? { initialPrompt: options.initialPrompt } : {}),
      idempotencyKey: options.idempotencyKey,
      ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
      ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
      ...(options.attachments && options.attachments.length > 0
        ? { attachments: options.attachments }
        : {}),
      ...(options.git ? { git: options.git } : {}),
      ...(options.worktree ? { worktree: options.worktree } : {}),
      ...(options.autoArchive !== undefined ? { autoArchive: options.autoArchive } : {}),
      ...(options.worktreeName ? { worktreeName: options.worktreeName } : {}),
      ...(options.labels && Object.keys(options.labels).length > 0
        ? { labels: options.labels }
        : {}),
    });

    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent.create.response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
    if (payload.error || !payload.agent) {
      throw new Error(payload.error ?? "Agent creation failed");
    }
    return payload.agent;
  }

  async deleteAgent(agentId: string): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.delete.request",
      agentId,
      requestId,
    });
    await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.delete.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.archive.request",
      agentId,
      requestId,
    });
    const result = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.archive.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    return { archivedAt: result.archivedAt };
  }

  async detachAgent(agentId: string): Promise<void> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"agent.detach.response">({
      message: {
        type: "agent.detach.request",
        agentId,
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "detachAgent rejected");
    }
  }

  async updateAgent(
    agentId: string,
    updates: { name?: string; labels?: Record<string, string> },
  ): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.update.request",
      agentId,
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.labels && Object.keys(updates.labels).length > 0
        ? { labels: updates.labels }
        : {}),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.update.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "updateAgent rejected");
    }
  }

  async renameProject(
    projectId: string,
    customName: string | null,
    requestId?: string,
  ): Promise<{ customName: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "project.rename.request",
        projectId,
        customName,
      },
      responseType: "project.rename.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "renameProject rejected");
    }
    return { customName: payload.customName };
  }

  async setProjectIcon(
    projectId: string,
    source: ProjectIconSource,
    requestId?: string,
  ): Promise<void> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"project.icon.set.response">({
      requestId,
      message: { type: "project.icon.set.request", projectId, source },
    });
    if (!payload.accepted) throw new Error(payload.error ?? "setProjectIcon rejected");
  }

  async removeProject(
    projectId: string,
    requestId?: string,
  ): Promise<{ removedWorkspaceIds: string[] }> {
    const payload = await this.sendNamespacedCorrelatedSessionRequest<"project.remove.response">({
      requestId,
      message: {
        type: "project.remove.request",
        projectId,
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "removeProject rejected");
    }
    return { removedWorkspaceIds: payload.removedWorkspaceIds };
  }

  async setWorkspaceTitle(
    workspaceId: string,
    title: string | null,
    requestId?: string,
  ): Promise<{ title: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.title.set.request",
        workspaceId,
        title,
      },
      responseType: "workspace.title.set.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setWorkspaceTitle rejected");
    }
    return { title: payload.title };
  }

  async setWorkspacePinned(
    workspaceId: string,
    pinned: boolean,
    requestId?: string,
  ): Promise<{ pinnedAt: string | null }> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.pin.set.request",
        workspaceId,
        pinned,
      },
      responseType: "workspace.pin.set.response",
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setWorkspacePinned rejected");
    }
    return { pinnedAt: payload.pinnedAt };
  }

  async inspectWorkspaceRecovery(
    workspaceId: string,
    requestId?: string,
  ): Promise<WorkspaceRecoveryState> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.recovery.inspect.response">({
        requestId,
        message: {
          type: "workspace.recovery.inspect.request",
          workspaceId,
        },
      });
    return payload.state;
  }

  async restoreWorkspace(workspaceId: string, requestId?: string): Promise<void> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"workspace.recovery.restore.response">({
        requestId,
        message: {
          type: "workspace.recovery.restore.request",
          workspaceId,
        },
        timeout: 150_000,
      });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "Workspace recovery was rejected by the host");
    }
  }

  async resumeAgent(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
  ): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.resume.request",
      requestId,
      handle,
      ...(overrides ? { overrides } : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const resumed = AgentResumedStatusPayloadSchema.safeParse(msg.payload);
        if (resumed.success && resumed.data.requestId === requestId) {
          return resumed.data;
        }
        return null;
      },
    });

    return status.agent;
  }

  async importAgent(input: ImportAgentInput): Promise<AgentSnapshotPayload> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.import.request",
      requestId,
      ...("providerId" in input
        ? { providerId: input.providerId, providerHandleId: input.providerHandleId }
        : { provider: input.provider, sessionId: input.sessionId }),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.labels && Object.keys(input.labels).length > 0 ? { labels: input.labels } : {}),
    });

    const status = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const resumed = AgentResumedStatusPayloadSchema.safeParse(msg.payload);
        if (resumed.success && resumed.data.requestId === requestId) {
          return resumed.data;
        }

        const failed = AgentCreateFailedStatusPayloadSchema.safeParse(msg.payload);
        if (failed.success && failed.data.requestId === requestId) {
          return failed.data;
        }

        return null;
      },
    });

    if (status.status === "agent_create_failed") {
      throw new Error(status.error);
    }

    return status.agent;
  }

  async refreshAgent(agentId: string, requestId?: string): Promise<AgentRefreshedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.refresh.request",
      agentId,
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const refreshed = AgentRefreshedStatusPayloadSchema.safeParse(msg.payload);
        if (refreshed.success && refreshed.data.requestId === resolvedRequestId) {
          return refreshed.data;
        }
        return null;
      },
    });
  }

  async fetchAgentTimeline(
    agentId: string,
    options: FetchAgentTimelineOptions = {},
  ): Promise<FetchAgentTimelinePayload> {
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.timeline.get.request",
      agentId,
      requestId: resolvedRequestId,
      ...(options.direction ? { direction: options.direction } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
      ...(options.projection ? { projection: options.projection } : {}),
      ...(options.mergeWindow === true ? { mergeWindow: true } : {}),
      ...(options.allowCached === true ? { allowCached: true } : {}),
    });

    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.timeline.get.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (payload.error) {
      throw new Error(payload.error);
    }

    return payload;
  }

  async appendAgentTimelineItem(
    agentId: string,
    item: Omit<import("@ait/protocol/agent-types").PluginTimelineItem, "pluginId">,
  ): Promise<{ seq: number; epoch: string }> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "agent.timeline.append.request", requestId, agentId, item },
      responseType: "agent.timeline.append.response",
    });
    return { seq: payload.seq, epoch: payload.epoch };
  }

  async searchAgentTimeline({
    agentId,
    query,
    cursor,
  }: AgentTimelineSearchOptions): Promise<AgentTimelineSearchPayload> {
    const requestId = this.createRequestId();
    const payload = await this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "agent.timeline.search.request", requestId, agentId, query, cursor },
      responseType: "agent.timeline.search.response",
    });
    if (payload.error) throw new Error(payload.error);
    return payload;
  }

  async listAgentTimelinePrompts(
    agentId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<AgentTimelinePromptIndexPayload> {
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.timeline.list_prompts.request",
      agentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.timeline.list_prompts.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  async listSubagents(
    parentAgentId: string,
    options: { requestId?: string; timeout?: number; subagentId?: string } = {},
  ): Promise<
    Extract<SessionOutboundMessage, { type: "agent.subagents.list.response" }>["payload"]
  > {
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.subagents.list.request",
      parentAgentId,
      subagentId: options.subagentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.subagents.list.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  /** Guide one observed native child through its parent's live managed writer. */
  async guideSubagent(
    parentAgentId: string,
    childAgentId: string,
    message: string,
    options: { requestId?: string; timeout?: number; expectedRevision?: number } = {},
  ): Promise<
    Extract<SessionOutboundMessage, { type: "agent.subagents.guide.response" }>["payload"]
  > {
    if (this.lastServerInfoMessage?.features?.subagentControls !== true) {
      throw Object.assign(new Error("Subagent controls are unavailable on this host"), {
        code: "unsupported_capability",
      });
    }
    const requestId = this.createRequestId(options.requestId);
    const message_ = SessionInboundMessageSchema.parse({
      type: "agent.subagents.guide.request",
      parentAgentId,
      childAgentId,
      message,
      expectedRevision: options.expectedRevision,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message: message_,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.subagents.guide.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  /** Stop one observed native child through its parent's live managed writer. */
  async stopSubagent(
    parentAgentId: string,
    childAgentId: string,
    options: { requestId?: string; timeout?: number; expectedRevision?: number } = {},
  ): Promise<
    Extract<SessionOutboundMessage, { type: "agent.subagents.stop.response" }>["payload"]
  > {
    if (this.lastServerInfoMessage?.features?.subagentControls !== true) {
      throw Object.assign(new Error("Subagent controls are unavailable on this host"), {
        code: "unsupported_capability",
      });
    }
    const requestId = this.createRequestId(options.requestId);
    const message_ = SessionInboundMessageSchema.parse({
      type: "agent.subagents.stop.request",
      parentAgentId,
      childAgentId,
      expectedRevision: options.expectedRevision,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message: message_,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.subagents.stop.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  async listProviderSubagents(
    parentAgentId: string,
    options: { requestId?: string; timeout?: number } = {},
  ): Promise<ProviderSubagentListPayload> {
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.provider_subagents.list.request",
      parentAgentId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.provider_subagents.list.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  async fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options: FetchProviderSubagentTimelineOptions = {},
  ): Promise<ProviderSubagentTimelinePayload> {
    // COMPAT(projectedSubagentTimeline): added after v0.8.0, remove after 2027-03-14.
    if (this.lastServerInfoMessage?.features?.projectedSubagentTimeline !== true) {
      throw new Error("Update the host to view subagent conversations.");
    }
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.provider_subagents.timeline.get.request",
      parentAgentId,
      subagentId,
      requestId,
      ...(options.direction ? { direction: options.direction } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(typeof options.limit === "number" ? { limit: options.limit } : {}),
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: options.timeout,
      options: { skipQueue: true },
      select: (response) =>
        response.type === "agent.provider_subagents.timeline.get.response" &&
        response.payload.requestId === requestId
          ? response.payload
          : null,
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
    return payload;
  }

  observeTimeline(
    agentIds: string[],
    options?: { signal?: AbortSignal },
  ): OwnedSubscription<CorrelatedResponsePayload<"agent.timeline.set_subscription.response">> {
    return this.observe(
      "agent.timeline.set_subscription.response",
      { type: "agent.timeline.set_subscription.request", agentIds },
      options,
    );
  }

  subscribeAgentTimeline(
    agentId: string,
    handler: (message: TimelineMessage) => void,
  ): TimelineSubscription {
    return subscribeTimeline(agentId, this.observeTimeline([agentId]), handler, (error) =>
      this.logger.error({ err: error }, "Timeline observation failed"),
    );
  }

  async buildAgentForkContext(
    agentId: string,
    options: AgentForkContextOptions = {},
  ): Promise<AgentForkContextPayload> {
    const resolvedRequestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.fork_context.request",
      agentId,
      requestId: resolvedRequestId,
      ...(options.boundaryCursor ? { boundaryCursor: options.boundaryCursor } : {}),
      ...(options.boundaryMessageId ? { boundaryMessageId: options.boundaryMessageId } : {}),
    });

    const payload = await this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: 15000,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.fork_context.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (payload.error) {
      throw new Error(payload.error);
    }

    return payload;
  }

  async compactAgentContext(input: AgentContextCompactOptions): Promise<string> {
    const requestId = this.createRequestId(input.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.context.compact.request",
      requestId,
      cwd: input.cwd,
      provider: input.provider,
      model: input.model ?? null,
      thinkingOptionId: input.thinkingOptionId ?? null,
      context: input.context,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      timeout: 90_000,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.context.compact.response" || msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    return payload.summary;
  }

  // ============================================================================
  // Agent Interaction
  // ============================================================================

  async sendAgentMessage(
    agentId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<void> {
    await this.sendAgentMessageWithPlacement(agentId, text, options);
  }

  async sendAgentMessageWithPlacement(
    agentId: string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<{ messageId: string; placement?: AgentMessagePlacement }> {
    const requestId = this.createRequestId();
    const messageId = options?.messageId ?? crypto.randomUUID();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.message.send.request",
      requestId,
      agentId,
      text,
      ...(messageId ? { messageId } : {}),
      ...(options?.activeTurnBehavior ? { activeTurnBehavior: options.activeTurnBehavior } : {}),
      ...(options?.images ? { images: options.images } : {}),
      ...(options?.attachments ? { attachments: options.attachments } : {}),
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.message.send.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "sendAgentMessage rejected");
    }
    return {
      messageId: payload.messageId ?? messageId,
      ...(payload.placement ? { placement: payload.placement } : {}),
    };
  }

  /** Whether the host advertises host-owned input queue projection and controls. */
  supportsAgentInputQueue(): boolean {
    return this.lastServerInfoMessage?.features?.agentInputQueue === true;
  }

  async updateAgentQueue(
    agentId: string,
    params: { messageId: string; action: AgentQueueUpdateAction; text?: string },
  ): Promise<UpdateAgentQueueResponseMessage["payload"]> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.queue.update.request",
      requestId,
      agentId,
      messageId: params.messageId,
      action: params.action,
      ...(params.text === undefined ? {} : { text: params.text }),
    });
    return this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.queue.update.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async sendMessage(agentId: string, text: string, options?: SendMessageOptions): Promise<void> {
    await this.sendAgentMessage(agentId, text, options);
  }

  async rewindAgent(
    agentId: string,
    messageId: string,
    mode: "conversation" | "files" | "both",
  ): Promise<AgentRewindResponseMessage["payload"]> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.rewind.request",
      requestId,
      agentId,
      messageId,
      mode,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.rewind.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!payload.ok) {
      throw new Error(payload.error ?? "Agent rewind failed");
    }
    return payload;
  }

  async cancelAgent(agentId: string, options?: { keepQueue?: boolean }): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.cancel.request",
      agentId,
      ...(options?.keepQueue ? { keepQueue: true } : {}),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.cancel.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (payload.error) {
      throw new Error(payload.error);
    }
  }

  /** Whether the host advertises the typed BTW surface (`sideQuestions`). */
  supportsSideQuestions(): boolean {
    return this.lastServerInfoMessage?.features?.sideQuestions === true;
  }

  /**
   * Ask a side question, or follow up an existing topic via `recordId`.
   *
   * The returned receipt is durable: replaying the same `requestId` returns the
   * stored receipt instead of executing again, `rejected` carries a stable
   * `reason`, and `uncertain` means acceptance could not be confirmed. Callers
   * reconcile an uncertain receipt; it must never be retried automatically.
   */
  async askSideQuestion(options: {
    agentId: string;
    question: string;
    recordId?: string;
    requestId?: string;
  }): Promise<SideAskResponseMessage["payload"]> {
    this.requireSideQuestionsSupport();
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.side_question.ask.request",
      agentId: options.agentId,
      question: options.question,
      ...(options.recordId === undefined ? {} : { recordId: options.recordId }),
      requestId,
    });
    return this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.side_question.ask.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  /**
   * Cancel one topic, or the running topic when `recordId` is absent.
   *
   * Returns `true` only when the daemon confirmed a cancellation; a failed
   * cancel never reports success.
   */
  async cancelSideQuestion(options: {
    agentId: string;
    recordId?: string;
    requestId?: string;
  }): Promise<boolean> {
    this.requireSideQuestionsSupport();
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.side_question.cancel.request",
      agentId: options.agentId,
      ...(options.recordId === undefined ? {} : { recordId: options.recordId }),
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.side_question.cancel.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    return payload.cancelled;
  }

  /** Return fixed context and every BTW turn for a new editable session; never runs inference. */
  async transferSideQuestion(options: {
    agentId: string;
    recordId: string;
    requestId?: string;
  }): Promise<SideTransferResponseMessage["payload"]> {
    this.requireSideQuestionsSupport();
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.side_question.transfer.request",
      agentId: options.agentId,
      recordId: options.recordId,
      requestId,
    });
    return this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent.side_question.transfer.response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
  }

  /** Read the bounded side-question projection without starting inference. */
  async listSideQuestions(options: {
    agentId: string;
    requestId?: string;
  }): Promise<SideHistoryResponseMessage["payload"]> {
    this.requireSideQuestionsSupport();
    const requestId = this.createRequestId(options.requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.side_question.history.request",
      agentId: options.agentId,
      requestId,
    });
    return this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.side_question.history.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  async setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.mode.set.request",
      agentId,
      modeId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.mode.set.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    }).catch((error: unknown) => {
      if (error instanceof DaemonRpcError && error.code !== "agent_io") throw error;
      throw new AgentConfigUncertainError();
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentMode rejected");
    }
    return payload.notice ?? null;
  }

  async selectAgentModelPreset(
    agentId: string,
    preset: { name: string; source: "ait" | "global" | "project" },
  ): Promise<AgentProviderNotice | null> {
    this.requireModelPresetSelectionSupport();
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.model_preset.select.request",
      agentId,
      ...preset,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent.model_preset.select.response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    }).catch((error: unknown) => {
      if (error instanceof DaemonRpcError && error.code !== "agent_io") throw error;
      throw new AgentConfigUncertainError();
    });
    if (!payload.accepted) throw new Error(payload.error ?? "selectAgentModelPreset rejected");
    return payload.notice ?? null;
  }

  async getAgentModelPresetContext(agentId: string) {
    this.requireModelPresetSelectionSupport();
    const requestId = this.createRequestId();
    return this.sendRequest({
      requestId,
      message: { type: "agent.model_preset.context.request", agentId, requestId },
      options: { skipQueue: true },
      select: (msg) =>
        msg.type === "agent.model_preset.context.response" && msg.payload.requestId === requestId
          ? msg.payload
          : null,
    });
  }

  async setAgentModel(
    agentId: string,
    modelId: string | null,
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.model.set.request",
      agentId,
      modelId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.model.set.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    }).catch((error: unknown) => {
      if (error instanceof DaemonRpcError && error.code !== "agent_io") throw error;
      throw new AgentConfigUncertainError();
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentModel rejected");
    }
    return payload.notice ?? null;
  }

  async setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.feature.set.request",
      agentId,
      featureId,
      value,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.feature.set.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    }).catch((error: unknown) => {
      if (error instanceof DaemonRpcError && error.code !== "agent_io") throw error;
      throw new AgentConfigUncertainError();
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentFeature rejected");
    }
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.thinking.set.request",
      agentId,
      thinkingOptionId,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.thinking.set.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    }).catch((error: unknown) => {
      if (error instanceof DaemonRpcError && error.code !== "agent_io") throw error;
      throw new AgentConfigUncertainError();
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "setAgentThinkingOption rejected");
    }
    return payload.notice ?? null;
  }

  /**
   * Applies a whole agent-config bundle in one request. Use this instead of
   * chaining the single-field setters when the values belong together so client
   * interruption and other mutations cannot interleave between steps. A
   * provider rejection can still leave earlier steps applied.
   * Gated on `server_info.features.agentConfigApply`.
   */
  async applyAgentConfig(
    agentId: string,
    config: AgentConfigApply,
  ): Promise<AgentProviderNotice | null> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "agent.config.apply.request",
      agentId,
      config,
      requestId,
    });
    const payload = await this.sendRequest({
      requestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.config.apply.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    }).catch((error: unknown) => {
      if (error instanceof DaemonRpcError && error.code !== "agent_io") throw error;
      throw new AgentConfigUncertainError();
    });
    if (!payload.accepted) {
      throw new Error(payload.error ?? "applyAgentConfig rejected");
    }
    return payload.notice ?? null;
  }

  async restartServer(
    reason?: string,
    requestId?: string,
    options?: { timeout?: number },
  ): Promise<RestartRequestedStatusPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "server.restart.request",
      ...(reason && reason.trim().length > 0 ? { reason } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: options?.timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "status") {
          return null;
        }
        const restarted = RestartRequestedStatusPayloadSchema.safeParse(msg.payload);
        if (!restarted.success) {
          return null;
        }
        if (restarted.data.requestId !== resolvedRequestId) {
          return null;
        }
        return restarted.data;
      },
    });
  }

  async updateDaemon(requestId?: string): Promise<DaemonUpdateResponse["payload"]> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "daemon.update.request",
      requestId: resolvedRequestId,
    });
    return this.sendRequest({
      requestId: resolvedRequestId,
      message,
      timeout: 300_000, // 5 minutes — npm update can be slow on remote machines
      options: { skipQueue: true },
      select: (msg) => {
        const parsed = DaemonUpdateResponseSchema.safeParse(msg);
        if (!parsed.success) {
          return null;
        }
        if (parsed.data.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return parsed.data.payload;
      },
    });
  }

  // ============================================================================
  // Audio / Voice
  // ============================================================================

  async setVoiceMode(enabled: boolean, agentId?: string): Promise<SetVoiceModePayload> {
    const requestId = this.createRequestId();
    const message = SessionInboundMessageSchema.parse({
      type: "voice.mode.set.request",
      enabled,
      ...(agentId ? { agentId } : {}),
      requestId,
    });
    const response = await this.sendRequest({
      requestId,
      message,
      select: (msg) => {
        if (msg.type !== "voice.mode.set.response") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        return msg.payload;
      },
    });
    if (!response.accepted) {
      const codeSuffix =
        typeof response.reasonCode === "string" && response.reasonCode.trim().length > 0
          ? ` (${response.reasonCode})`
          : "";
      throw new Error((response.error ?? "Failed to set voice mode") + codeSuffix);
    }
    return response;
  }

  async sendVoiceAudioChunk(audio: string, format: string, isLast = false): Promise<void> {
    this.sendSessionMessage({ type: "voice.audio.chunk", audio, format, isLast });
  }

  async startDictationStream(dictationId: string, format: string): Promise<void> {
    const ack = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation.stream.ack") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        if (msg.payload.ackSeq !== -1) {
          return null;
        }
        return msg.payload;
      },
      30000,
      { skipQueue: true },
    );
    const ackPromise = ack.promise.then(() => undefined);

    const streamError = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation.stream.error") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      30000,
      { skipQueue: true },
    );
    const errorPromise = streamError.promise.then((payload) => {
      throw new Error(payload.error);
    });

    const cleanupError = new Error("Cancelled dictation start waiter");
    try {
      this.sendSessionMessageStrict({ type: "dictation.stream.start", dictationId, format });
      await Promise.race([ackPromise, errorPromise]);
    } finally {
      ack.cancel(cleanupError);
      streamError.cancel(cleanupError);
      void ackPromise.catch(() => undefined);
      void errorPromise.catch(() => undefined);
    }
  }

  sendDictationStreamChunk(dictationId: string, seq: number, audio: string, format: string): void {
    this.sendSessionMessageStrict({
      type: "dictation.stream.chunk",
      dictationId,
      seq,
      audio,
      format,
    });
  }

  async finishDictationStream(
    dictationId: string,
    finalSeq: number,
  ): Promise<{ dictationId: string; text: string }> {
    const final = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation.stream.final") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      0,
      { skipQueue: true },
    );

    const streamError = this.waitForWithCancel(
      (msg) => {
        if (msg.type !== "dictation.stream.error") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      0,
      { skipQueue: true },
    );

    const finishAccepted = this.waitForWithCancel<DictationFinishAcceptedPayload>(
      (msg) => {
        if (msg.type !== "dictation.stream.finish.accepted") {
          return null;
        }
        if (msg.payload.dictationId !== dictationId) {
          return null;
        }
        return msg.payload;
      },
      DEFAULT_DICTATION_FINISH_ACCEPT_TIMEOUT_MS,
      { skipQueue: true },
    );

    const finalPromise = final.promise;
    const errorPromise = streamError.promise.then((payload) => {
      throw new Error(payload.error);
    });
    const finishAcceptedPromise = finishAccepted.promise;

    const finalOutcomePromise = finalPromise.then((payload) => ({
      kind: "final" as const,
      payload,
    }));
    const errorOutcomePromise = errorPromise.then(
      () => ({
        kind: "error" as const,
        error: new Error("Unexpected dictation stream error state"),
      }),
      (error) => ({
        kind: "error" as const,
        error: error instanceof Error ? error : new Error(String(error)),
      }),
    );
    const finishAcceptedOutcomePromise = finishAcceptedPromise.then(
      (payload) => ({ kind: "accepted" as const, payload }),
      (error) => {
        if (isWaiterTimeoutError(error)) {
          return { kind: "accepted_timeout" as const };
        }
        return {
          kind: "accepted_error" as const,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      },
    );

    const waitForFinalResult = async (
      timeoutMs: number,
    ): Promise<{ dictationId: string; text: string }> => {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        const outcome = await Promise.race([finalOutcomePromise, errorOutcomePromise]);
        if (outcome.kind === "error") {
          throw outcome.error;
        }
        return outcome.payload;
      }

      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<{ kind: "timeout" }>((resolve) => {
        timeoutHandle = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
      });

      const outcome = await Promise.race([
        finalOutcomePromise,
        errorOutcomePromise,
        timeoutPromise,
      ]);

      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }

      if (outcome.kind === "timeout") {
        throw new Error(`Timeout waiting for dictation finalization (${timeoutMs}ms)`);
      }
      if (outcome.kind === "error") {
        throw outcome.error;
      }
      return outcome.payload;
    };

    const cleanupError = new Error("Cancelled dictation finish waiter");
    try {
      this.sendSessionMessageStrict({
        type: "dictation.stream.finish",
        dictationId,
        finalSeq,
      });
      const firstOutcome = await Promise.race([
        finalOutcomePromise,
        errorOutcomePromise,
        finishAcceptedOutcomePromise,
      ]);

      if (firstOutcome.kind === "final") {
        return firstOutcome.payload;
      }
      if (firstOutcome.kind === "error") {
        throw firstOutcome.error;
      }

      if (firstOutcome.kind === "accepted") {
        return await waitForFinalResult(
          firstOutcome.payload.timeoutMs + DEFAULT_DICTATION_FINISH_TIMEOUT_GRACE_MS,
        );
      }

      return await waitForFinalResult(DEFAULT_DICTATION_FINISH_FALLBACK_TIMEOUT_MS);
    } finally {
      final.cancel(cleanupError);
      streamError.cancel(cleanupError);
      finishAccepted.cancel(cleanupError);
      void finalPromise.catch(() => undefined);
      void errorPromise.catch(() => undefined);
      void finishAcceptedPromise.catch(() => undefined);
    }
  }

  cancelDictationStream(dictationId: string): void {
    this.sendSessionMessageStrict({ type: "dictation.stream.cancel", dictationId });
  }

  async abortRequest(): Promise<void> {
    this.sendSessionMessage({ type: "voice.abort.request" });
  }

  async audioPlayed(id: string): Promise<void> {
    this.sendSessionMessage({ type: "voice.audio.played", id });
  }

  // ============================================================================
  // Git Operations
  // ============================================================================

  async getCheckoutStatus(
    cwd: string,
    options?: { requestId?: string },
  ): Promise<CheckoutStatusPayload> {
    const requestId = options?.requestId;

    if (!requestId) {
      const existing = this.checkoutStatusInFlight.get(cwd);
      if (existing) {
        return existing;
      }
    }

    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "checkout.status.get.request",
      cwd,
      requestId: resolvedRequestId,
    });

    const responsePromise = this.sendRequest({
      requestId: resolvedRequestId,
      message,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "checkout.status.get.response") {
          return null;
        }
        if (msg.payload.requestId !== resolvedRequestId) {
          return null;
        }
        return msg.payload;
      },
    });

    if (!requestId) {
      this.checkoutStatusInFlight.set(cwd, responsePromise);
      void responsePromise
        .finally(() => {
          if (this.checkoutStatusInFlight.get(cwd) === responsePromise) {
            this.checkoutStatusInFlight.delete(cwd);
          }
        })
        .catch(() => undefined);
    }

    return responsePromise;
  }

  private normalizeCheckoutDiffCompare(compare: CheckoutDiffCompare): CheckoutDiffCompare {
    const ignoreWhitespace = compare.ignoreWhitespace === true ? { ignoreWhitespace: true } : {};
    if (compare.mode === "uncommitted") {
      return { mode: "uncommitted", ...ignoreWhitespace };
    }
    const trimmedBaseRef = compare.baseRef?.trim();
    return {
      mode: compare.mode,
      ...(trimmedBaseRef ? { baseRef: trimmedBaseRef } : {}),
      ...ignoreWhitespace,
    };
  }

  observeCheckoutDiff(
    cwd: string,
    compare: CheckoutDiffCompare,
    options?: { requestId?: string; signal?: AbortSignal },
  ): OwnedSubscription<SubscribeCheckoutDiffPayload> {
    return this.observe(
      "checkout.diff.subscribe.response",
      {
        type: "checkout.diff.subscribe.request",
        cwd,
        compare: this.normalizeCheckoutDiffCompare(compare),
      },
      options,
    );
  }

  async checkoutCommit(
    cwd: string,
    input: { message?: string; addAll?: boolean },
    requestId?: string,
  ): Promise<CheckoutCommitPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.commit.request",
        cwd,
        message: input.message,
        addAll: input.addAll,
      },
      responseType: "checkout.commit.response",
    });
  }

  async checkoutMerge(
    cwd: string,
    input: { baseRef?: string; strategy?: "merge" | "squash"; requireCleanTarget?: boolean },
    requestId?: string,
  ): Promise<CheckoutMergePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.merge.request",
        cwd,
        baseRef: input.baseRef,
        strategy: input.strategy,
        requireCleanTarget: input.requireCleanTarget,
      },
      responseType: "checkout.merge.response",
    });
  }

  async checkoutResetWorkspace(
    cwd: string,
    workspaceId: string,
    initialBranch: string,
    requestId?: string,
  ): Promise<CheckoutResetWorkspacePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "checkout.reset_workspace.request", cwd, workspaceId, initialBranch },
      responseType: "checkout.reset_workspace.response",
    });
  }

  async checkoutPull(cwd: string, requestId?: string): Promise<CheckoutPullPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.pull.request",
        cwd,
      },
      responseType: "checkout.pull.response",
    });
  }

  /**
   * Record the base branch of the checkout's worktree, in place of the default branch. With
   * `workspaceId`, the workspace registered at `cwd` also keeps it for a later restore.
   */
  async checkoutSetBase(
    cwd: string,
    baseRef: string,
    workspaceId?: string | null,
    requestId?: string,
  ): Promise<CheckoutSetBasePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.set_base.request",
        cwd,
        baseRef,
        ...(workspaceId ? { workspaceId } : {}),
      },
      responseType: "checkout.set_base.response",
    });
  }

  async checkoutRebase(cwd: string, requestId?: string): Promise<CheckoutRebasePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "checkout.rebase.request", cwd },
      responseType: "checkout.rebase.response",
    });
  }

  async checkoutPush(cwd: string, requestId?: string): Promise<CheckoutPushPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { type: "checkout.push.request", cwd },
      responseType: "checkout.push.response",
    });
  }

  async checkoutRefresh(cwd: string, requestId?: string): Promise<CheckoutRefreshPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.refresh.request",
        cwd,
      },
      responseType: "checkout.refresh.response",
    });
  }

  async listCheckoutCommits(
    cwd: string,
    requestId?: string,
  ): Promise<{ baseRef: string | null; commits: CheckoutCommit[] }> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commits.list.response">({
        requestId,
        message: {
          type: "checkout.commits.list.request",
          cwd,
        },
        timeout: 60000,
      });
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    return { baseRef: payload.baseRef, commits: payload.commits };
  }

  async getCommitFileDiff(
    cwd: string,
    sha: string,
    path: string,
    requestId?: string,
  ): Promise<{ file: ParsedDiffFile | null }> {
    const payload =
      await this.sendNamespacedCorrelatedSessionRequest<"checkout.commits.file_diff.response">({
        requestId,
        message: {
          type: "checkout.commits.file_diff.request",
          cwd,
          sha,
          path,
        },
        timeout: 60000,
      });
    if (payload.error) {
      throw new Error(payload.error.message);
    }
    return { file: payload.file };
  }

  async checkoutPrCreate(
    cwd: string,
    input: { title?: string; body?: string; baseRef?: string },
    requestId?: string,
  ): Promise<CheckoutPrCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.pr.create.request",
        cwd,
        title: input.title,
        body: input.body,
        baseRef: input.baseRef,
      },
      responseType: "checkout.pr.create.response",
    });
  }

  async checkoutPrUpdate(
    cwd: string,
    input: { expectedUrl: string; action: CheckoutPrUpdate },
    requestId?: string,
  ): Promise<CheckoutPrUpdateResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.pr.update.request",
        cwd,
        expectedUrl: input.expectedUrl,
        action: input.action,
      },
      responseType: "checkout.pr.update.response",
    });
  }

  async checkoutPrMerge(
    cwd: string,
    input: { method: CheckoutPrMergeMethod; expectedUrl?: string },
    requestId?: string,
  ): Promise<CheckoutPrMergePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.pr.merge.request",
        cwd,
        expectedUrl: input.expectedUrl,
        mergeMethod: input.method,
      },
      responseType: "checkout.pr.merge.response",
    });
  }

  async checkoutForgeSetAutoMerge(
    cwd: string,
    input: { enabled: true; method: CheckoutPrMergeMethod } | { enabled: false },
    requestId?: string,
  ): Promise<CheckoutForgeSetAutoMergePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.forge.set_auto_merge.response">({
      requestId,
      message: {
        type: "checkout.forge.set_auto_merge.request",
        cwd,
        enabled: input.enabled,
        ...(input.enabled ? { mergeMethod: input.method } : {}),
      },
      timeout: 60000,
    });
  }

  async checkoutGithubSetAutoMerge(
    cwd: string,
    input: { enabled: true; method: CheckoutPrMergeMethod } | { enabled: false },
    requestId?: string,
  ): Promise<CheckoutGithubSetAutoMergePayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.github.set_auto_merge.response">({
      requestId,
      message: {
        type: "checkout.github.set_auto_merge.request",
        cwd,
        enabled: input.enabled,
        ...(input.enabled ? { mergeMethod: input.method } : {}),
      },
    });
  }

  async checkoutForgeGetCheckDetails(
    input: {
      part?: "overview" | "log";
      cwd: string;
      repoOwner?: string;
      repoName?: string;
      checkRunId?: number;
      workflowRunId?: number;
      changeRequestNumber?: number;
    },
    requestId?: string,
  ): Promise<CheckoutForgeGetCheckDetailsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.forge.get_check_details.response">(
      {
        requestId,
        message: {
          type: "checkout.forge.get_check_details.request",
          ...(input.part ? { part: input.part } : {}),
          cwd: input.cwd,
          repoOwner: input.repoOwner,
          repoName: input.repoName,
          checkRunId: input.checkRunId,
          workflowRunId: input.workflowRunId,
          changeRequestNumber: input.changeRequestNumber,
        },
        timeout: 60000,
      },
    );
  }

  async checkoutGithubGetCheckDetails(
    input: {
      cwd: string;
      repoOwner?: string;
      repoName?: string;
      checkRunId?: number;
      workflowRunId?: number;
    },
    requestId?: string,
  ): Promise<CheckoutGithubGetCheckDetailsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.github.get_check_details.response">(
      {
        requestId,
        message: {
          type: "checkout.github.get_check_details.request",
          cwd: input.cwd,
          repoOwner: input.repoOwner,
          repoName: input.repoName,
          checkRunId: input.checkRunId,
          workflowRunId: input.workflowRunId,
        },
      },
    );
  }

  async checkoutPrStatus(
    cwd: string,
    requestId?: string,
    options?: { preferCached?: boolean },
  ): Promise<CheckoutPrStatusPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.pr.status.request",
        cwd,
        ...(options?.preferCached ? { preferCached: true } : {}),
      },
      responseType: "checkout.pr.status.response",
    });
  }

  async checkoutGithubBrowse(
    input: Omit<CheckoutGithubBrowseRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<CheckoutGithubBrowseResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { ...input, type: "checkout.github.browse.request" },
      responseType: "checkout.github.browse.response",
    });
  }

  async checkoutGithubChange(
    input: Omit<CheckoutGithubChangeRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<CheckoutGithubChangeResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { ...input, type: "checkout.github.change.request" },
      responseType: "checkout.github.change.response",
    });
  }

  async githubAccount(
    input: Omit<GithubAccountRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<GithubAccountResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { ...input, type: "github.account.request" },
      responseType: "github.account.response",
    });
  }

  async workspacePrFollowSet(
    input: Omit<WorkspacePrFollowSetRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<WorkspacePrFollowSetResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { ...input, type: "workspace.pr_follow.set.request" },
      responseType: "workspace.pr_follow.set.response",
    });
  }

  async checkoutPrDiff(
    input: Omit<CheckoutPrDiffRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<CheckoutPrDiffResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { ...input, type: "checkout.pr.diff.request" },
      responseType: "checkout.pr.diff.response",
    });
  }

  async checkoutPrRerun(
    input: Omit<CheckoutPrRerunRequest, "type" | "requestId">,
    requestId?: string,
  ): Promise<CheckoutPrRerunResponse["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: { ...input, type: "checkout.pr.rerun.request" },
      responseType: "checkout.pr.rerun.response",
    });
  }

  async pullRequestTimeline(
    input: {
      cwd: string;
      prNumber: number;
      repoOwner: string;
      repoName: string;
      cacheOnly?: boolean;
    },
    requestId?: string,
  ): Promise<PullRequestTimelinePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.pr.timeline.request",
        ...(input.cacheOnly ? { cacheOnly: true } : {}),
        cwd: input.cwd,
        prNumber: input.prNumber,
        repoOwner: input.repoOwner,
        repoName: input.repoName,
      },
      responseType: "checkout.pr.timeline.response",
    });
  }

  async checkoutSwitchBranch(
    cwd: string,
    branch: string,
    requestId?: string,
  ): Promise<CheckoutSwitchBranchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.branch.switch.request",
        cwd,
        branch,
      },
      responseType: "checkout.branch.switch.response",
    });
  }

  async stashSave(
    cwd: string,
    options?: { branch?: string },
    requestId?: string,
  ): Promise<StashSavePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.stash.save.request",
        cwd,
        branch: options?.branch,
      },
      responseType: "checkout.stash.save.response",
    });
  }

  async stashPop(cwd: string, stashIndex: number, requestId?: string): Promise<StashPopPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.stash.pop.request",
        cwd,
        stashIndex,
      },
      responseType: "checkout.stash.pop.response",
    });
  }

  async stashList(
    cwd: string,
    options?: { paseoOnly?: boolean },
    requestId?: string,
  ): Promise<StashListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.stash.list.request",
        cwd,
        paseoOnly: options?.paseoOnly,
      },
      responseType: "checkout.stash.list.response",
    });
  }

  async getPaseoWorktreeList(
    input: { cwd?: string; repoRoot?: string },
    requestId?: string,
  ): Promise<PaseoWorktreeListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.worktree.list.request",
        cwd: input.cwd,
        repoRoot: input.repoRoot,
      },
      responseType: "workspace.worktree.list.response",
    });
  }

  async archivePaseoWorktree(
    input: {
      worktreePath?: string;
      repoRoot?: string;
      branchName?: string;
      workspaceId?: string;
      scope?: "workspace" | "worktree";
    },
    requestId?: string,
  ): Promise<PaseoWorktreeArchivePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.worktree.archive.request",
        worktreePath: input.worktreePath,
        repoRoot: input.repoRoot,
        branchName: input.branchName,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
      },
      responseType: "workspace.worktree.archive.response",
    });
  }

  /**
   * Check out one more project into a super workspace. Requires `workspaceSuperMembers`.
   * Failures the host understands resolve with `workspace: null` and an `error`.
   */
  addSuperWorkspaceMember(input: {
    workspaceId: string;
    projectId: string;
  }): Promise<SuperWorkspaceMemberPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.member.add.response">({
      message: {
        type: "workspace.member.add.request",
        workspaceId: input.workspaceId,
        projectId: input.projectId,
      },
      // A checkout of a large repository has no useful upper bound.
      timeout: 0,
    });
  }

  /**
   * Delete one member's worktree, with its uncommitted changes, and take it off a super
   * workspace. The branch stays. Requires `workspaceSuperMembers`; failures resolve as for
   * `addSuperWorkspaceMember`.
   */
  removeSuperWorkspaceMember(input: {
    workspaceId: string;
    projectId: string;
  }): Promise<SuperWorkspaceMemberPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.member.remove.response">({
      message: {
        type: "workspace.member.remove.request",
        workspaceId: input.workspaceId,
        projectId: input.projectId,
      },
      // The project's own teardown command runs first.
      timeout: 0,
    });
  }

  /**
   * Write an isolated directory's changes to the directory it was copied from. Requires
   * `workspaceDirectoryApply`. Without `force`, files that changed on both sides are returned
   * as `conflicts` and nothing is written. Failures the host understands resolve with an
   * `error`.
   */
  applyWorkspaceDirectory(input: {
    workspaceId: string;
    force?: boolean;
  }): Promise<WorkspaceDirectoryApplyPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.directory.apply.response">({
      message: {
        type: "workspace.directory.apply.request",
        workspaceId: input.workspaceId,
        ...(input.force ? { force: true } : {}),
      },
      // Comparing a large directory has no useful upper bound.
      timeout: 0,
    });
  }

  /**
   * Replace the files of a workspace with those a turn left behind; `commit` comes from that
   * turn's Timeline entry. Requires `workspaceTurnCheckpoints`. Failures the host understands
   * resolve with `commit: null` and an `error`.
   */
  rewindWorkspaceTurn(input: {
    workspaceId: string;
    commit: string;
  }): Promise<WorkspaceTurnRewindPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.turn.rewind.response">({
      message: {
        type: "workspace.turn.rewind.request",
        workspaceId: input.workspaceId,
        commit: input.commit,
      },
      // Agents finish what they are doing first, and a large tree takes a while to save.
      timeout: 0,
    });
  }

  /**
   * Create a workspace with the files a turn left behind. Requires `workspaceTurnCheckpoints`.
   * Failures the host understands resolve with `workspace: null` and an `error`.
   */
  forkWorkspaceTurn(input: {
    sourceWorkspaceId: string;
    commit: string;
    branchName?: string;
    title?: string;
  }): Promise<WorkspaceTurnForkPayload> {
    return this.sendNamespacedCorrelatedSessionRequest<"workspace.turn.fork.response">({
      message: {
        type: "workspace.turn.fork.request",
        sourceWorkspaceId: input.sourceWorkspaceId,
        commit: input.commit,
        ...(input.branchName !== undefined ? { branchName: input.branchName } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
      },
      timeout: 0,
    });
  }

  async createPaseoWorktree(
    input: CreatePaseoWorktreeInput,
    requestId?: string,
  ): Promise<CreatePaseoWorktreePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.worktree.create.request",
        cwd: input.cwd,
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        worktreeSlug: input.worktreeSlug,
        ...(input.firstAgentContext !== undefined
          ? { firstAgentContext: input.firstAgentContext }
          : {}),
        ...(input.refName !== undefined ? { refName: input.refName } : {}),
        ...(input.action !== undefined ? { action: input.action } : {}),
        ...(input.checkoutSource !== undefined ? { checkoutSource: input.checkoutSource } : {}),
        ...(input.githubPrNumber !== undefined ? { githubPrNumber: input.githubPrNumber } : {}),
      },
      responseType: "workspace.worktree.create.response",
    });
  }

  async createWorkspace(
    input: CreateWorkspaceRequestOptions,
    requestId?: string,
  ): Promise<WorkspaceCreatePayload> {
    if (input.agent?.modelPreset) this.requireModelPresetSelectionSupport();
    const resolvedRequestId = this.createRequestId(requestId ?? input.requestId);
    const result = await this.creations.createWorkspace({
      ...input,
      requestId: resolvedRequestId,
      ...(input.agent
        ? { agent: { ...input.agent, config: resolveAgentConfig(input.agent) } }
        : {}),
    });
    return {
      ...result,
      workspace: result.workspace ?? null,
      agent: result.agent ?? undefined,
      setupTerminalId: result.setupTerminalId ?? null,
      requestId: result.requestId ?? resolvedRequestId,
    };
  }

  private async createLegacyWorkspace(
    input: CreateWorkspaceRequestOptions,
    requestId?: string,
  ): Promise<WorkspaceCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "workspace.create.request",
        source: input.source,
        // COMPAT(workspaceRequestReceipts): added in v0.8.0; remove after 2027-03-15 once the daemon floor supports workspace receipts.
        ...(this.lastServerInfoMessage?.features?.workspaceRequestReceipts &&
        input.idempotencyKey !== undefined
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.firstAgentContext !== undefined
          ? { firstAgentContext: input.firstAgentContext }
          : {}),
      },
      responseType: "workspace.create.response",
    });
  }

  async getBranchSuggestions(
    options: { cwd: string; query?: string; limit?: number },
    requestId?: string,
  ): Promise<BranchSuggestionsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "checkout.branch.suggestions.request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
      },
      responseType: "checkout.branch.suggestions.response",
    });
  }

  async searchForge(
    options: {
      cwd: string;
      query: string;
      limit?: number;
      kinds?: ForgeSearchRequest["kinds"];
      state?: ForgeSearchRequest["state"];
    },
    requestId?: string,
  ): Promise<ForgeSearchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "forge.search.request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
        kinds: options.kinds,
        state: options.state,
      },
      responseType: "forge.search.response",
      timeout: 15000,
    });
  }

  async searchGitHub(
    options: {
      cwd: string;
      query: string;
      limit?: number;
      kinds?: GitHubSearchRequest["kinds"];
    },
    requestId?: string,
  ): Promise<GitHubSearchPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "github.search.request",
        cwd: options.cwd,
        query: options.query,
        limit: options.limit,
        kinds: options.kinds,
      },
      responseType: "github.search.response",
    });
  }

  async getDirectorySuggestions(
    options: {
      query: string;
      limit?: number;
      cwd?: string;
      includeFiles?: boolean;
      includeDirectories?: boolean;
      matchMode?: "fuzzy" | "suffix";
    },
    requestId?: string,
  ): Promise<DirectorySuggestionsPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "directory.suggestions.request",
        query: options.query,
        cwd: options.cwd,
        includeFiles: options.includeFiles,
        includeDirectories: options.includeDirectories,
        matchMode: options.matchMode,
        limit: options.limit,
      },
      responseType: "directory.suggestions.response",
      // Home-tree scans on large home dirs can take several seconds; don't cut
      // the suggestion request off early (it would surface as an empty list).
    });
  }

  // ============================================================================
  // File Explorer
  // ============================================================================

  private async requestFileExplorer(
    cwd: string,
    path: string,
    mode: "list" | "file",
    requestId?: string,
    acceptBinary = false,
    maxBytes?: number,
  ): Promise<FileExplorerPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "fs.explorer.request",
        cwd,
        path,
        mode,
        ...(acceptBinary ? { acceptBinary: true } : {}),
        ...(maxBytes ? { maxBytes } : {}),
      },
      responseType: "fs.explorer.response",
    });
  }

  async listDirectory(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileExplorerDirectoryPayload> {
    const payload = await this.requestFileExplorer(cwd, path, "list", requestId);
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.directory) {
      throw new Error("Directory listing unavailable.");
    }
    return payload.directory;
  }

  async readFile(
    cwd: string,
    path: string,
    requestId?: string,
    maxBytes?: number,
  ): Promise<FileReadResult> {
    const resolvedRequestId = this.createRequestId(requestId);
    this.pendingBinaryFileReads.set(resolvedRequestId, { cwd, path, maxBytes });
    try {
      const payload = await this.requestFileExplorer(
        cwd,
        path,
        "file",
        resolvedRequestId,
        true,
        maxBytes,
      );
      if (payload.error) {
        throw new Error(payload.error);
      }
      const binaryResult = this.completedBinaryFileReads.get(resolvedRequestId);
      if (binaryResult) {
        this.completedBinaryFileReads.delete(resolvedRequestId);
        return binaryResult;
      }
      if (!payload.file) {
        throw new Error("File unavailable.");
      }
      return legacyExplorerFileToBytes(payload.file);
    } finally {
      this.pendingBinaryFileReads.delete(resolvedRequestId);
      this.activeBinaryFileTransfers.delete(resolvedRequestId);
    }
  }

  observeFile(input: {
    cwd: string;
    path: string;
    signal?: AbortSignal;
  }): OwnedSubscription<CorrelatedResponsePayload<"fs.file.subscribe.response">> {
    return this.observe(
      "fs.file.subscribe.response",
      { type: "fs.file.subscribe.request", cwd: input.cwd, path: input.path },
      { signal: input.signal },
    );
  }

  async subscribeFile(
    input: { cwd: string; path: string; signal?: AbortSignal },
    onUpdate: (version: FileVersion) => void,
  ): Promise<{
    initial: FileVersion;
    subscription: OwnedSubscription<CorrelatedResponsePayload<"fs.file.subscribe.response">>;
    unsubscribe: () => Promise<void>;
  }> {
    const subscription = this.observeFile(input);
    let initial = true;
    subscription.subscribe({
      snapshot: (snapshot) => {
        // The initial version is returned below. Subsequent snapshots repair reconnects.
        if (!initial) onUpdate(snapshot.initial);
        initial = false;
      },
      update: (message) => {
        if (message.type === "fs.file.update") onUpdate(message.payload.version);
      },
    });
    const snapshot = await subscription.ready;
    return { initial: snapshot.initial, subscription, unsubscribe: subscription.release };
  }

  async writeFile(input: {
    cwd: string;
    path: string;
    content: string;
    expectedModifiedAt: string;
    expectedRevision?: string;
  }): Promise<FileWriteResult> {
    const payload = await this.sendCorrelatedSessionRequest({
      message: { type: "fs.file.write.request", ...input },
      responseType: "fs.file.write.response",
    });
    return payload.result;
  }

  async createFileEntry(input: {
    cwd: string;
    parentPath: string;
    name: string;
    kind: "file" | "directory";
  }): Promise<CorrelatedResponsePayload<"fs.entry.create.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.create.response">({
      message: { type: "fs.entry.create.request", ...input },
    });
  }

  async renameFileEntry(input: {
    cwd: string;
    path: string;
    name: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.rename.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.rename.response">({
      message: { type: "fs.entry.rename.request", ...input },
    });
  }

  async duplicateFileEntry(input: {
    cwd: string;
    path: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.duplicate.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.duplicate.response">({
      message: { type: "fs.entry.duplicate.request", ...input },
    });
  }

  async deleteFileEntry(input: {
    cwd: string;
    path: string;
  }): Promise<CorrelatedResponsePayload<"fs.entry.delete.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"fs.entry.delete.response">({
      message: { type: "fs.entry.delete.request", ...input },
    });
  }

  async checkoutDiscardChanges(
    cwd: string,
    input: { paths: string[] },
  ): Promise<CorrelatedResponsePayload<"checkout.discard_changes.response">> {
    return this.sendNamespacedCorrelatedSessionRequest<"checkout.discard_changes.response">({
      message: { type: "checkout.discard_changes.request", cwd, paths: input.paths },
    });
  }

  async uploadFile(input: FileUploadInput): Promise<FileUploadResult> {
    const bytes = asUint8Array(input.bytes);
    if (!bytes) {
      throw new Error("File bytes are required.");
    }
    const chunkSize = input.chunkSize ?? 128 * 1024;
    if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > 256 * 1024)
      throw new Error("Invalid file upload chunk size");
    if (
      this.queuedUploadCount >= 16 ||
      this.queuedUploadBytes + bytes.byteLength > 512 * 1024 * 1024
    ) {
      throw new Error("File upload queue capacity exceeded");
    }
    const transport = this.transport;
    const previous = this.uploadTail;
    let release!: () => void;
    this.uploadTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.queuedUploadCount++;
    this.queuedUploadBytes += bytes.byteLength;
    try {
      await previous;
      if (this.transport !== transport || this.connectionState.status !== "connected") {
        throw new DaemonConnectionError("Connection changed while waiting to upload");
      }
      return await this.uploadFileNow(input, bytes, chunkSize);
    } finally {
      this.queuedUploadCount--;
      this.queuedUploadBytes -= bytes.byteLength;
      release();
    }
  }

  private async uploadFileNow(
    input: FileUploadInput,
    bytes: Uint8Array,
    chunkSize: number,
  ): Promise<FileUploadResult> {
    const uploadTransport = this.transport;
    const resolvedRequestId = this.createRequestId(input.requestId);
    const modifiedAt = input.modifiedAt ?? new Date().toISOString();
    const responsePromise = this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message: {
        type: "file.upload.request",
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: bytes.byteLength,
        modifiedAt,
        requestId: resolvedRequestId,
      },
      responseType: "file.upload.response",
      timeout: 0,
      options: { skipQueue: true },
    });

    let rejectDrain: ((error: Error) => void) | null = null;
    const timeout = (message: string) => {
      const error = new DaemonConnectionError(message, "DAEMON_REQUEST_TIMEOUT");
      this.rejectWaitersForRequestId(resolvedRequestId, error);
      rejectDrain?.(error);
    };
    const totalTimer = setTimeout(() => timeout("File upload exceeded 30 minutes"), 30 * 60_000);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const progress = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => timeout("File upload made no progress for 60 seconds"), 60_000);
    };
    const drain = async () => {
      // Keep only the current frame's cancellation handler, not one response waiter per chunk.
      // The final response may arrive before its ACK; retain ownership until ACK is drained.
      await new Promise<void>((resolve, reject) => {
        rejectDrain = reject;
        Promise.resolve(uploadTransport?.drain?.()).then(resolve, reject);
      });
      rejectDrain = null;
      progress();
    };
    progress();
    let settled = false;
    void responsePromise.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    try {
      this.sendBinaryFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileBegin,
          requestId: resolvedRequestId,
          metadata: {
            mime: input.mimeType,
            size: bytes.byteLength,
            encoding: "binary",
            modifiedAt,
            fileName: input.fileName,
          },
        }),
      );

      await drain();
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        // Native WebSocket.send encodes binary synchronously. Let rendering and
        // incoming messages run between bounded pieces on every platform.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (settled) return await responsePromise;
        if (this.transport !== uploadTransport || this.connectionState.status !== "connected") {
          throw new DaemonConnectionError("Connection changed during file upload");
        }
        this.sendBinaryFrame(
          encodeFileTransferFrame({
            opcode: FileTransferOpcode.FileChunk,
            requestId: resolvedRequestId,
            payload: bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength)),
          }),
        );
        await drain();
      }

      if (settled) return await responsePromise;
      if (this.transport !== uploadTransport || this.connectionState.status !== "connected") {
        throw new DaemonConnectionError("Connection changed during file upload");
      }
      this.sendBinaryFrame(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileEnd,
          requestId: resolvedRequestId,
        }),
      );
      await drain();
      return await responsePromise;
    } catch (error) {
      this.rejectWaitersForRequestId(
        resolvedRequestId,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    } finally {
      rejectDrain = null;
      clearTimeout(idleTimer);
      clearTimeout(totalTimer);
    }
  }

  async requestDownloadToken(
    cwd: string,
    path: string,
    requestId?: string,
  ): Promise<FileDownloadTokenPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "fs.file.download_token.request",
        cwd,
        path,
      },
      responseType: "fs.file.download_token.response",
    });
  }

  async requestProjectIcon(
    projectId: string,
    requestId?: string,
  ): Promise<ProjectIconResponse["payload"]> {
    return this.getProjectIcon(projectId, requestId);
  }

  async getProjectIcon(
    projectId: string,
    requestId?: string,
  ): Promise<ProjectIconGetResponse["payload"]> {
    return this.sendNamespacedCorrelatedSessionRequest<"project.icon.get.response">({
      requestId,
      message: { type: "project.icon.get.request", projectId },
    });
  }

  // ============================================================================
  // Provider Models / Commands
  // ============================================================================

  async listProviderModels(
    provider: AgentProvider,
    options?: { cwd?: string; requestId?: string },
  ): Promise<ListProviderModelsPayload> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.models.list.request",
        provider,
        cwd: options?.cwd,
      },
      responseType: "provider.models.list.response",
      // Provider SDK cold starts (especially model discovery) can exceed 60s.
      timeout: 90000,
    });
    return normalizeListProviderModelsPayload(payload);
  }

  async listProviderModes(
    provider: AgentProvider,
    options?: { cwd?: string; requestId?: string },
  ): Promise<ListProviderModesPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.modes.list.request",
        provider,
        cwd: options?.cwd,
      },
      responseType: "provider.modes.list.response",
      timeout: 90000,
    });
  }

  async listProviderFeatures(
    draftConfig: ListCommandsDraftConfig,
    options?: { requestId?: string },
  ): Promise<ListProviderFeaturesPayload> {
    const payload = await this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.features.list.request",
        draftConfig,
      },
      responseType: "provider.features.list.response",
      timeout: 90000,
    });
    return normalizeListProviderFeaturesPayload(payload);
  }

  async listAvailableProviders(options?: {
    requestId?: string;
  }): Promise<ListAvailableProvidersPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.available.list.request",
      },
      responseType: "provider.available.list.response",
    });
  }

  async getProvidersSnapshot(options?: {
    cwd?: string;
    ifNoneMatch?: string;
    requestId?: string;
  }): Promise<GetProvidersSnapshotPayload> {
    const payload = await this.requestProvidersSnapshot(options);
    return normalizeProvidersSnapshotPayload(payload, this.config.providerSnapshots !== "wire");
  }

  private requestProvidersSnapshot(options?: {
    cwd?: string;
    ifNoneMatch?: string;
    requestId?: string;
  }): Promise<GetProvidersSnapshotPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.snapshot.get.request",
        cwd: options?.cwd,
        ifNoneMatch: options?.ifNoneMatch,
      },
      responseType: "provider.snapshot.get.response",
    });
  }

  async getDaemonConfig(
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "daemon.config.get.request",
      },
      responseType: "daemon.config.get.response",
    });
  }

  /** Read this daemon host's shared resource snapshot. History is opt-in. */
  async getHostStats(
    includeHistory = false,
  ): Promise<import("@ait/protocol/host-monitor").HostSnapshot> {
    if (this.lastServerInfoMessage?.features?.hostStats !== true) {
      throw new Error("Update the host to read resource statistics.");
    }
    const transport = this.transport;
    await this.owned.whenRestored();
    if (!this.isConnected || this.transport !== transport)
      throw new DaemonConnectionError("Host connection changed");
    if (this.hostStatsInFlight && includeHistory && !this.hostStatsInFlight.includeHistory) {
      await this.hostStatsInFlight.promise;
      return this.getHostStats(true);
    }
    const task =
      this.hostStatsInFlight?.promise ??
      this.sendCorrelatedSessionRequest({
        message: { type: "daemon.host_stats.request", includeHistory },
        responseType: "daemon.host_stats.response",
        timeout: 5_000,
      });
    this.hostStatsInFlight ??= { promise: task, includeHistory };
    try {
      const snapshot = await task;
      return includeHistory ? snapshot : { ...snapshot, history: [] };
    } finally {
      if (this.hostStatsInFlight?.promise === task) this.hostStatsInFlight = null;
    }
  }

  async getDaemonStatus(options?: DaemonStatusOptions): Promise<DaemonStatusPayload> {
    if (!this.lastServerInfoMessage) throw new DaemonConnectionError("Transport not connected");
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "daemon.get_status.request",
      },
      responseType: "daemon.get_status.response",
      timeout: options?.timeout,
    });
  }

  async getPublicationStatus() {
    return this.sendNamespacedCorrelatedSessionRequest<"publication.status.response">({
      message: { type: "publication.status.request" },
    });
  }

  async authorizePublication(
    authorization: import("@ait/protocol/publication").PublicationAuthorization,
    mode: "explicit" | "initial" = "explicit",
  ) {
    return this.sendNamespacedCorrelatedSessionRequest<"publication.authorize.response">({
      message: { type: "publication.authorize.request", authorization, mode },
    });
  }

  async disconnectPublication() {
    return this.sendNamespacedCorrelatedSessionRequest<"publication.stop.response">({
      message: { type: "publication.stop.request" },
    });
  }

  async collectDiagnostics(requestId?: string): Promise<DiagnosticsPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId,
      message: {
        type: "diagnostics.request",
      },
    });
  }

  async patchDaemonConfig(
    config: MutableDaemonConfigPatch,
    requestId?: string,
  ): Promise<{ requestId: string; config: MutableDaemonConfig }> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "daemon.config.set.request",
        config,
      },
      responseType: "daemon.config.set.response",
    });
  }

  sendBrowserAutomationExecuteResponse(response: BrowserAutomationExecuteResponse): void {
    this.sendSessionMessageStrict(response);
  }

  async readProjectConfig(repoRoot: string, requestId?: string): Promise<ReadProjectConfigPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "project.config.read.request",
        repoRoot,
      },
      responseType: "project.config.read.response",
    });
  }

  async writeProjectConfig(input: WriteProjectConfigInput): Promise<WriteProjectConfigPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      message: {
        type: "project.config.write.request",
        repoRoot: input.repoRoot,
        config: input.config,
        expectedRevision: input.expectedRevision,
      },
      responseType: "project.config.write.response",
    });
  }

  async refreshProvidersSnapshot(options?: {
    cwd?: string;
    providers?: AgentProvider[];
    requestId?: string;
  }): Promise<RefreshProvidersSnapshotPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.snapshot.refresh.request",
        cwd: options?.cwd,
        providers: options?.providers,
      },
      responseType: "provider.snapshot.refresh.response",
      timeout: 120000,
    });
  }

  /** Configure host-owned model connections. Credentials are write-only. */
  async manageModelConnections(
    provider: AgentProvider,
    action: ProviderConnectionAction,
    options?: { requestId?: string },
  ): Promise<ProviderConnectionResponseMessage["payload"]> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: { type: "provider.connection.request", provider, action },
      responseType: "provider.connection.response",
      timeout: 30000,
    });
  }

  async getProviderDiagnostic(
    provider: AgentProvider,
    options?: { requestId?: string },
  ): Promise<ProviderDiagnosticPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.diagnostic.request",
        provider,
      },
      responseType: "provider.diagnostic.response",
      timeout: 180000,
    });
  }

  /** Describe the store behind one provider's presets and what it supports. */
  async describeProviderPresets(
    provider: AgentProvider,
    cwd?: string,
    options?: { requestId?: string },
  ): Promise<ProviderPresetDescriptorPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.presets.describe.request",
        provider,
        ...(cwd ? { cwd } : {}),
      },
      responseType: "provider.presets.describe.response",
      timeout: 120000,
    });
  }

  async listProviderPresets(
    provider: AgentProvider,
    cwd?: string,
    options?: { requestId?: string },
  ): Promise<ProviderPresetListPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.presets.list.request",
        provider,
        ...(cwd ? { cwd } : {}),
      },
      responseType: "provider.presets.list.response",
      timeout: 180000,
    });
  }

  async saveProviderPreset(
    provider: AgentProvider,
    preset: ProviderPresetInput,
    cwd?: string,
    options?: { requestId?: string; original?: string },
  ): Promise<ProviderPresetMutationPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.presets.save.request",
        provider,
        preset,
        ...(cwd ? { cwd } : {}),
        ...(options?.original ? { original: options.original } : {}),
      },
      responseType: "provider.presets.save.response",
      timeout: 660000,
    });
  }

  async deleteProviderPreset(
    provider: AgentProvider,
    name: string,
    cwd?: string,
    options?: { requestId?: string },
  ): Promise<ProviderPresetMutationPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.presets.delete.request",
        provider,
        name,
        ...(cwd ? { cwd } : {}),
      },
      responseType: "provider.presets.delete.response",
      timeout: 660000,
    });
  }

  async listProviderUsage(options?: {
    requestId?: string;
    agentId?: string;
    providerId?: string;
    forceRefresh?: boolean;
  }): Promise<ProviderUsageListPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options?.requestId,
      message: {
        type: "provider.usage.list.request",
        ...(options?.agentId ? { agentId: options.agentId } : {}),
        ...(options?.providerId ? { providerId: options.providerId } : {}),
        ...(options?.forceRefresh ? { forceRefresh: true } : {}),
      },
    });
  }

  /** Read counters for the current live session without starting or resuming one. */
  async getAgentStatistics(options: {
    agentId: string;
    requestId?: string;
  }): Promise<AgentStatistics> {
    if (this.lastServerInfoMessage?.features?.agentStatistics !== true) {
      throw Object.assign(new Error("Agent statistics unavailable"), {
        code: "unsupported_capability",
      });
    }
    const { requestId, ...params } = options;
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId,
      message: { type: "agent.statistics.get.request", ...params },
    });
  }

  /**
   * Summarize this host's harness usage ledger over `[from, to)` (Unix ms, UTC), grouped by
   * `groupBy`. Requires `features.providerUsageLedger`.
   */
  async listUsageLedger(options: {
    from: number;
    to: number;
    groupBy: UsageLedgerGroup[];
    requestId?: string;
  }): Promise<ProviderUsageLedgerPayload> {
    return this.sendNamespacedCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "provider.usage.ledger.request",
        from: options.from,
        to: options.to,
        groupBy: options.groupBy,
      },
    });
  }

  async listCommands(options: ListCommandsOptions): Promise<ListCommandsPayload>;
  async listCommands(agentId: string, requestId?: string): Promise<ListCommandsPayload>;
  async listCommands(
    agentId: string,
    options?: LegacyListCommandsOptions,
  ): Promise<ListCommandsPayload>;
  async listCommands(
    input: ListCommandsOptions | string,
    legacyOptions?: LegacyListCommandsOptions | string,
  ): Promise<ListCommandsPayload> {
    const options = normalizeListCommandsOptions(input, legacyOptions);
    const params = {
      agentId: options.agentId,
      ...(options.draftConfig ? { draftConfig: options.draftConfig } : {}),
    };
    if (this.lastServerInfoMessage?.features?.agentCommandOwnership === true) {
      const result = await this.sendCorrelatedSessionRequest({
        requestId: options.requestId,
        message: { type: "agent.commands.list.v2.request", ...params },
        responseType: "agent.commands.list.v2.response",
      });
      return {
        ...result,
        ownershipComplete:
          result.ownershipApplicable && result.error === null && result.ownershipComplete,
      };
    }
    const result = await this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: { type: "agent.commands.list.request", ...params },
      responseType: "agent.commands.list.response",
    });
    return { ...result, ownershipApplicable: false, ownershipComplete: false };
  }

  // ============================================================================
  // Permissions
  // ============================================================================

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
    options?: { requestingAgentId?: string },
  ): Promise<void> {
    await this.respondToPermissionAndWait(agentId, requestId, response, undefined, options);
  }

  async getAgentSkillsStatus(): Promise<AgentSkillsStatus> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.skills.get_status.request", requestId },
      responseType: "agent.skills.get_status.response",
    });
  }

  async reconcileAgentSkills(): Promise<AgentSkillsStatus> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.skills.reconcile.request", requestId },
      responseType: "agent.skills.reconcile.response",
    });
  }

  async uninstallAgentSkills(): Promise<AgentSkillsStatus> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: { type: "agent.skills.uninstall.request", requestId },
      responseType: "agent.skills.uninstall.response",
    });
  }

  async saveAgentSkillsSelection(
    selection: AgentSkillSelection,
    confirmedRemovals?: readonly string[],
  ): Promise<AgentSkillsSaveResult> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "agent.skills.save_selection.request",
        requestId,
        selection,
        ...(confirmedRemovals ? { confirmedRemovals: [...confirmedRemovals] } : {}),
      },
      responseType: "agent.skills.save_selection.response",
    });
  }

  async importLegacyAgentSkillsSelection(selection: AgentSkillSelection): Promise<{
    imported: boolean;
    selection: AgentSkillSelection;
  }> {
    const requestId = this.createRequestId();
    return this.sendCorrelatedSessionRequest({
      message: {
        type: "agent.skills.import_legacy_selection.request",
        requestId,
        selection,
      },
      responseType: "agent.skills.import_legacy_selection.response",
    });
  }

  async respondToPermissionAndWait(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
    timeout = PERMISSION_RESPONSE_TIMEOUT_MS,
    options?: { kind?: "question"; requestingAgentId?: string },
  ): Promise<AgentPermissionResolvedPayload> {
    // Structured question forms retain their independent, explicitly supplied deadline.
    if (options?.kind === "question")
      return this.sendPermissionResponse(
        agentId,
        requestId,
        response,
        timeout,
        options.requestingAgentId,
      );
    return this.permissionResponses.submit(
      agentId,
      requestId,
      response,
      timeout,
      options?.requestingAgentId ? { requestingAgentId: options.requestingAgentId } : undefined,
    );
  }

  private async sendPermissionResponse(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
    timeout: number,
    requestingAgentId?: string,
  ): Promise<AgentPermissionResolvedPayload> {
    if (!this.isConnected)
      throw new DaemonRpcError({
        requestId,
        requestType: "agent.permission.resolve.request",
        code: "not_connected",
        error: "Host is not connected",
      });
    const message = SessionInboundMessageSchema.parse({
      type: "agent.permission.resolve.request",
      agentId,
      requestId,
      response,
      ...(requestingAgentId ? { requestingAgentId } : {}),
    });
    const expectedAgentId = requestingAgentId ?? agentId;
    return this.sendRequest({
      requestId,
      message,
      timeout,
      options: { skipQueue: true },
      select: (msg) => {
        if (msg.type !== "agent.permission.resolved") {
          return null;
        }
        if (msg.payload.requestId !== requestId) {
          return null;
        }
        if (msg.payload.agentId !== expectedAgentId && msg.payload.agentId !== agentId) {
          return null;
        }
        return msg.payload;
      },
    });
  }

  // ============================================================================
  // Waiting / Streaming Helpers
  // ============================================================================

  async waitForAgentUpsert(
    agentId: string,
    predicate: (snapshot: AgentSnapshotPayload) => boolean,
    timeout = 60000,
  ): Promise<AgentSnapshotPayload> {
    const deadline = Date.now() + timeout;
    const remainingTimeoutMs = () => Math.max(1, deadline - Date.now());
    const timeoutError = () => new Error(`Timed out waiting for agent ${agentId}`);
    const fetchAgentWithinDeadline = () =>
      this.fetchAgent({ agentId, timeout: remainingTimeoutMs() }).catch(() => null);

    const initialResult = await fetchAgentWithinDeadline();
    if (initialResult && predicate(initialResult.agent)) {
      return initialResult.agent;
    }
    if (Date.now() >= deadline) {
      throw timeoutError();
    }

    return await new Promise<AgentSnapshotPayload>((resolve, reject) => {
      let settled = false;
      let pollInFlight = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe: (() => void) | null = null;

      const finish = (
        result: { kind: "ok"; snapshot: AgentSnapshotPayload } | { kind: "error"; error: Error },
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        if (result.kind === "ok") {
          resolve(result.snapshot);
          return;
        }
        reject(result.error);
      };

      const maybeResolve = (snapshot: AgentSnapshotPayload | null) => {
        if (!snapshot) {
          return false;
        }
        if (!predicate(snapshot)) {
          return false;
        }
        finish({ kind: "ok", snapshot });
        return true;
      };

      const poll = async () => {
        if (settled || pollInFlight) {
          return;
        }
        pollInFlight = true;
        try {
          const result = await fetchAgentWithinDeadline();
          maybeResolve(result?.agent ?? null);
        } finally {
          pollInFlight = false;
        }
      };

      unsubscribe = this.on("agent.update", (message) => {
        if (settled) {
          return;
        }
        if (message.payload.kind !== "upsert") {
          return;
        }
        const snapshot = message.payload.agent;
        if (snapshot.id !== agentId) {
          return;
        }
        maybeResolve(snapshot);
      });

      const remaining = Math.max(1, deadline - Date.now());
      timeoutTimer = setTimeout(() => {
        finish({
          kind: "error",
          error: timeoutError(),
        });
      }, remaining);

      pollTimer = setInterval(() => {
        void poll();
      }, 250);
      void poll();
    });
  }

  async waitForFinish(agentId: string, timeout = 60000): Promise<WaitForFinishResult> {
    const requestId = this.createRequestId();
    const hasTimeout = Number.isFinite(timeout) && timeout > 0;
    const message = SessionInboundMessageSchema.parse({
      type: "agent.finish.wait.request",
      requestId,
      agentId,
      ...(hasTimeout ? { timeoutMs: timeout } : {}),
    });
    const payload = await this.sendCorrelatedRequest({
      requestId,
      message,
      responseType: "agent.finish.wait.response",
      timeout: hasTimeout ? timeout + 5000 : 0,
      options: { skipQueue: true },
    });
    return {
      status: payload.status,
      final: payload.final,
      error: payload.error,
      lastMessage: payload.lastMessage,
    };
  }

  // ============================================================================
  // Terminals
  // ============================================================================

  observeTerminals(input: {
    cwd: string;
    workspaceId?: string;
    signal?: AbortSignal;
  }): OwnedSubscription<CorrelatedResponsePayload<"terminal.list.changed">> {
    const { signal, ...query } = input;
    return this.observe(
      "terminal.list.changed",
      { type: "terminal.list.subscribe.request", ...query },
      { signal },
    );
  }

  async listTerminals(
    cwd?: string,
    requestId?: string,
    options?: { workspaceId?: string },
  ): Promise<ListTerminalsPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "terminal.list.request",
      ...(cwd === undefined ? {} : { cwd }),
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "terminal.list.response",
      options: { skipQueue: true },
    });
  }

  async createTerminal(
    cwd: string,
    name?: string,
    requestId?: string,
    options?: {
      command?: string;
      args?: string[];
      workspaceId?: string;
      size?: { rows: number; cols: number };
    },
  ): Promise<CreateTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      ...options,
      type: "terminal.create.request",
      cwd,
      name,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "terminal.create.response",
      options: { skipQueue: true },
    });
  }

  async renameTerminal(input: RenameTerminalInput): Promise<RenameTerminalResult> {
    return this.sendCorrelatedSessionRequest({
      requestId: input.requestId,
      message: {
        type: "terminal.rename.request",
        terminalId: input.terminalId,
        title: input.title,
      },
      responseType: "terminal.rename.response",
    });
  }

  /**
   * Snapshot/restore and output arrive in receive. Subscribe to the returned handle
   * for terminal.stream.exit: payload.error means observation failure, not PTY exit.
   * Either outcome detaches this slot and releases the handle automatically.
   */
  observeTerminal(
    terminalId: string,
    receive: (event: TerminalStreamEvent) => void,
    options?: {
      restore?: SubscribeTerminalRequest["restore"];
      signal?: AbortSignal;
      requestId?: string;
    },
  ): OwnedSubscription<SubscribeTerminalPayload> {
    options?.signal?.throwIfAborted();
    const observation = this.observe(
      "terminal.subscribe.response",
      {
        type: "terminal.subscribe.request",
        terminalId,
        ...(options?.restore ? { restore: options.restore } : {}),
      },
      options,
    );
    let detach = () => {};
    let released = false;
    const release = () => {
      released = true;
      detach();
      options?.signal?.removeEventListener("abort", abort);
      return observation.release();
    };
    const abort = () => {
      void release().catch((error) => this.logger.error({ err: error }, "Terminal release failed"));
    };
    options?.signal?.addEventListener("abort", abort, { once: true });
    observation.subscribe({
      snapshot: (payload) => {
        detach();
        if (released || options?.signal?.aborted || payload.error !== null) return;
        const subscriptionId = payload.subscriptionId;
        detach = this.terminalStreams.attach(subscriptionId, terminalId, payload.slot, (event) => {
          if (released || observation.subscriptionId !== subscriptionId) return;
          try {
            receive(event);
          } catch (error) {
            this.logger.error({ err: error }, "Terminal observer failed");
          }
        });
      },
      update: (message) => {
        if (message.type === "terminal.stream.exit") {
          detach();
          queueMicrotask(abort);
        }
      },
      error: () => {
        detach();
      },
    });
    return {
      get subscriptionId() {
        return observation.subscriptionId;
      },
      ready: observation.ready,
      subscribe: observation.subscribe,
      release,
    };
  }

  async subscribeTerminal(
    terminalId: string,
    options?: {
      restore?: SubscribeTerminalRequest["restore"];
      signal?: AbortSignal;
      requestId?: string;
    },
  ): Promise<
    SubscribeTerminalPayload & { subscription: OwnedSubscription<SubscribeTerminalPayload> }
  > {
    const subscription = this.observeTerminal(terminalId, () => {}, options);
    return { ...(await subscription.ready), subscription };
  }

  sendTerminalInput(terminalId: string, message: TerminalInput["message"]): void {
    this.sendSessionMessage({ type: "terminal.input", terminalId, message });
  }

  async killTerminal(terminalId: string, requestId?: string): Promise<KillTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "terminal.kill.request",
      terminalId,
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "terminal.kill.response",
      options: { skipQueue: true },
    });
  }

  async closeItems(
    input: { agentIds?: string[]; terminalIds?: string[] },
    requestId?: string,
  ): Promise<CloseItemsPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "agent.items.close.request",
      agentIds: input.agentIds ?? [],
      terminalIds: input.terminalIds ?? [],
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "agent.items.close.response",
      options: { skipQueue: true },
    });
  }

  async captureTerminal(
    terminalId: string,
    options?: { start?: number; end?: number; stripAnsi?: boolean },
    requestId?: string,
  ): Promise<CaptureTerminalPayload> {
    const resolvedRequestId = this.createRequestId(requestId);
    const message = SessionInboundMessageSchema.parse({
      type: "terminal.capture.request",
      terminalId,
      ...(options?.start === undefined ? {} : { start: options.start }),
      ...(options?.end === undefined ? {} : { end: options.end }),
      ...(options?.stripAnsi === undefined ? {} : { stripAnsi: options.stripAnsi }),
      requestId: resolvedRequestId,
    });
    return this.sendCorrelatedRequest({
      requestId: resolvedRequestId,
      message,
      responseType: "terminal.capture.response",
      options: { skipQueue: true },
    });
  }

  async scheduleCreate(options: CreateScheduleOptions): Promise<ScheduleCreatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.create.request",
        workspaceId: options.workspaceId,
        ...(options.quotaFailureId !== undefined ? { quotaFailureId: options.quotaFailureId } : {}),
        ...(options.startAt ? { startAt: options.startAt } : {}),
        prompt: options.prompt,
        cadence: options.cadence,
        target: options.target,
        ...(options.name ? { name: options.name } : {}),
        ...(typeof options.maxRuns === "number" ? { maxRuns: options.maxRuns } : {}),
        ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
        ...(typeof options.runOnCreate === "boolean" ? { runOnCreate: options.runOnCreate } : {}),
      },
      responseType: "schedule.create.response",
    });
  }

  /** Workspace Bot RPCs use the same validated transport and request ownership as other requests. */
  async botRequest<M extends BotMethod>(method: M, params: BotParams<M>): Promise<BotResult<M>> {
    const requestId = this.createRequestId();
    const responseType = method.replace(/\.request$/, ".response");
    return this.sendRequest<BotResult<M>>({
      requestId,
      message: SessionInboundMessageSchema.parse({ ...params, type: method, requestId }),
      select: (message) => {
        if (message.type !== responseType || !("payload" in message)) return null;
        const payload = message.payload;
        if (!("requestId" in payload) || payload.requestId !== requestId) return null;
        // The schemas validate both sides; the method supplies their type correlation.
        return payload as BotResult<M>;
      },
    });
  }

  /**
   * Answer the question of `agentId`, the blocked worker a Workspace Bot ticket waits on (ADR-287).
   * The answer is recorded on the ticket and delivered to that worker; `delivered` is false when the
   * worker could not take it yet, in which case the host delivers it later. The host refuses it with
   * a conflict when the ticket no longer waits on `agentId`.
   */
  async answerWorkspaceBotTicket(
    workspaceId: string,
    ticketId: string,
    agentId: string,
    answer: string,
  ): Promise<BotResult<"bot.ticket.answer.request">> {
    return this.botRequest("bot.ticket.answer.request", {
      workspaceId,
      ticketId,
      agentId,
      answer,
    });
  }

  async scheduleList(
    options?: string | { requestId?: string; workspaceId?: string },
  ): Promise<ScheduleListPayload> {
    const requestId = typeof options === "string" ? options : options?.requestId;
    return this.sendCorrelatedSessionRequest({
      requestId,
      message: {
        type: "schedule.list.request",
        ...(typeof options === "object" && options.workspaceId
          ? { workspaceId: options.workspaceId }
          : {}),
      },
      responseType: "schedule.list.response",
    });
  }

  async scheduleInspect(options: InspectScheduleOptions): Promise<ScheduleInspectPayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.inspect.request",
        scheduleId: options.id,
      },
      responseType: "schedule.inspect.response",
    });
  }

  async schedulePause(options: InspectScheduleOptions): Promise<SchedulePausePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.pause.request",
        scheduleId: options.id,
      },
      responseType: "schedule.pause.response",
    });
  }

  async scheduleResume(options: InspectScheduleOptions): Promise<ScheduleResumePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.resume.request",
        scheduleId: options.id,
      },
      responseType: "schedule.resume.response",
    });
  }

  async scheduleDelete(options: InspectScheduleOptions): Promise<ScheduleDeletePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.delete.request",
        scheduleId: options.id,
      },
      responseType: "schedule.delete.response",
    });
  }

  async scheduleRunOnce(options: InspectScheduleOptions): Promise<ScheduleRunOncePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.run_once.request",
        scheduleId: options.id,
      },
      responseType: "schedule.run_once.response",
    });
  }

  /**
   * Run a schedule once and return when the run has started; its outcome lands in the schedule's
   * run history. An older daemon answers only when the run ends, so a long run times out there.
   */
  async scheduleStartRun(options: InspectScheduleOptions): Promise<ScheduleRunOncePayload> {
    if (this.lastServerInfoMessage?.features?.scheduleRunStart !== true) {
      return this.scheduleRunOnce(options);
    }
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.run_once.start.request",
        scheduleId: options.id,
      },
      responseType: "schedule.run_once.start.response",
    });
  }

  async scheduleUpdate(options: UpdateScheduleOptions): Promise<ScheduleUpdatePayload> {
    return this.sendCorrelatedSessionRequest({
      requestId: options.requestId,
      message: {
        type: "schedule.update.request",
        ...(options.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
        ...(options.target !== undefined ? { target: options.target } : {}),
        ...(options.startAt !== undefined ? { startAt: options.startAt } : {}),
        scheduleId: options.id,
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
        ...(options.cadence !== undefined ? { cadence: options.cadence } : {}),
        ...(options.newAgentConfig !== undefined ? { newAgentConfig: options.newAgentConfig } : {}),
        ...(options.maxRuns !== undefined ? { maxRuns: options.maxRuns } : {}),
        ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      },
      responseType: "schedule.update.response",
    });
  }

  onTerminalStreamEvent(handler: (event: TerminalStreamEvent) => void): () => void {
    return this.terminalStreams.onEvent(handler);
  }

  // ============================================================================
  // Internals
  // ============================================================================

  private createRequestId(requestId?: string): string {
    return requestId ?? crypto.randomUUID();
  }

  getLastServerInfoMessage(): ServerInfoStatusPayload | null {
    return this.lastServerInfoMessage;
  }

  private requireSideQuestionsSupport(): void {
    // COMPAT(sideQuestions): added in v0.2.11, remove gate after 2027-11-11.
    // A new client talking to an older host must say the host lacks the feature
    // rather than surfacing a generic "method not implemented" failure.
    if (this.lastServerInfoMessage?.features?.sideQuestions !== true) {
      throw new Error("This host does not support side questions. Update the host and retry.");
    }
  }

  private requireModelPresetSelectionSupport(): void {
    if (this.lastServerInfoMessage?.features?.agentModelPresetSelection !== true) {
      throw new Error(
        "This host cannot persist model preset selections. Update the host and retry.",
      );
    }
  }

  private resolveTransportUrlForAttempt(): string {
    return this.config.url;
  }

  private sendHelloMessage(): void {
    if (!this.transport) {
      this.scheduleReconnect({
        reason: "Transport unavailable before hello",
        event: "HELLO_TRANSPORT_MISSING",
        reasonCode: "transport_error",
      });
      return;
    }

    try {
      this.sendProtocolMessage({ type: "hello", clientId: this.config.clientId });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to send hello message";
      this.lastErrorValue = message;
      this.scheduleReconnect({
        reason: message,
        event: "HELLO_SEND_FAILED",
        reasonCode: "transport_error",
      });
    }
  }

  // Browsers throw InvalidAccessError for any close code but 1000 or 3000-4999.
  private disposeTransport(code = 1000, reason = "Reconnecting"): void {
    this.subscriptionCleanup.reset();
    this.hostStatsInFlight = null;
    this.owned.disconnected();
    this.providerSnapshotUpdates.clear();
    this.stopLivenessHeartbeat();
    this.cleanupTransport();
    if (this.transport) {
      try {
        this.transport.close(code, reason);
      } catch {
        // no-op
      }
      this.transport = null;
    }
  }

  private cleanupTransport(): void {
    this.resetConnectTimeout();
    if (this.pendingGenericTransportErrorTimeout) {
      clearTimeout(this.pendingGenericTransportErrorTimeout);
      this.pendingGenericTransportErrorTimeout = null;
    }
    for (const cleanup of this.transportCleanup) {
      try {
        cleanup();
      } catch {
        // no-op
      }
    }
    this.transportCleanup = [];
  }

  private resetConnectTimeout(): void {
    if (!this.connectTimeout) {
      return;
    }
    clearTimeout(this.connectTimeout);
    this.connectTimeout = null;
  }

  private handleProtocolMessage(data: unknown, metrics?: MessageMetrics): void {
    const rawBytes = asUint8Array(data);
    if (rawBytes) {
      this.tryHandleBinaryFrame(rawBytes);
      return;
    }
    // Validate the SDK's typed event projection without another JSON encode/decode.
    const parsedJson =
      data && typeof data === "object" && "type" in data && data.type === "connection.pong"
        ? data
        : { type: "session", message: data };
    const bytes = metrics?.bytes ?? 0;
    const parsed = validateWSOutboundMessage(parsedJson);
    if (!parsed.success) {
      const responseIdentity = extractCorrelatedResponseIdentity(parsedJson);
      const envelopeType =
        parsedJson != null &&
        typeof parsedJson === "object" &&
        "type" in parsedJson &&
        typeof parsedJson.type === "string"
          ? parsedJson.type
          : "unknown";
      const message =
        parsedJson != null && typeof parsedJson === "object" && "message" in parsedJson
          ? parsedJson.message
          : undefined;
      const msgType =
        message != null &&
        typeof message === "object" &&
        "type" in message &&
        typeof message.type === "string"
          ? message.type.slice(0, 128)
          : envelopeType;
      this.logger.warn(
        {
          msgType,
          envelopeType,
          requestId: responseIdentity?.requestId,
          serverId: this.lastServerInfoMessage?.serverId,
          serverVersion: this.lastServerInfoMessage?.version,
          bytes,
          issueCount: parsed.error.issues.length,
          issues: describeValidationIssues(parsed.error),
        },
        "Message validation failed",
      );
      if (responseIdentity) {
        this.rejectWaitersForRequestId(
          responseIdentity.requestId,
          new DaemonProtocolError(responseIdentity),
        );
      }
      return;
    }

    this.consecutiveLivenessFailures = 0;

    if (parsed.data.type === "connection.pong") {
      this.traceInstant("paseo.ws.message.inbound", {
        envelopeType: "connection.pong",
        messageType: "connection.pong",
      });
      this.resolvePingProbe();
      return;
    }

    this.traceInstant("paseo.ws.message.inbound", {
      envelopeType: "session",
      messageType: parsed.data.message.type,
    });
    this.handleSessionMessage(parsed.data.message);
  }

  private tryHandleBinaryFrame(rawBytes: Uint8Array): boolean {
    const fileFrame = decodeFileTransferFrame(rawBytes);
    if (fileFrame) {
      this.traceInstant("paseo.ws.message.inbound", {
        envelopeType: "binary",
        messageType: "file",
        opcode: String(fileFrame.opcode),
      });
      this.consecutiveLivenessFailures = 0;
      this.handleFileTransferFrame(fileFrame);
      return true;
    }

    const frame = decodeTerminalStreamFrame(rawBytes);
    if (!frame) {
      return false;
    }
    this.traceInstant("paseo.ws.message.inbound", {
      envelopeType: "binary",
      messageType: "terminal",
      opcode: String(frame.opcode),
    });
    this.consecutiveLivenessFailures = 0;
    this.terminalStreams.handleFrame(frame);
    return true;
  }

  private handleFileTransferFrame(frame: FileTransferFrame): void {
    if (frame.opcode === FileTransferOpcode.FileBegin) {
      const pending = this.pendingBinaryFileReads.get(frame.requestId);
      if (!pending) {
        return;
      }
      this.activeBinaryFileTransfers.set(frame.requestId, {
        ...pending,
        mime: frame.metadata.mime,
        size: frame.metadata.size,
        encoding: frame.metadata.encoding,
        modifiedAt: frame.metadata.modifiedAt,
        revision: frame.metadata.revision,
        chunks: [],
      });
      return;
    }

    const transfer = this.activeBinaryFileTransfers.get(frame.requestId);
    if (!transfer) {
      return;
    }

    if (frame.opcode === FileTransferOpcode.FileChunk) {
      // COMPAT(fileReadByteBudget): added in v0.5.0, remove after 2027-02-21 once daemon floor >= v0.5.0.
      // Old daemons stream despite maxBytes; discard before client-side accumulation.
      if (transfer.maxBytes && transfer.size > transfer.maxBytes) {
        return;
      }
      transfer.chunks.push(frame.payload);
      return;
    }

    // COMPAT(fileReadByteBudget): added in v0.5.0, remove after 2027-02-21 once daemon floor >= v0.5.0.
    if (transfer.maxBytes && transfer.size > transfer.maxBytes) {
      this.activeBinaryFileTransfers.delete(frame.requestId);
      this.handleSessionMessage({
        type: "fs.explorer.response",
        payload: {
          cwd: transfer.cwd,
          path: transfer.path,
          mode: "file",
          directory: null,
          file: null,
          error: "File is too large to display",
          requestId: frame.requestId,
        },
      });
      return;
    }

    const bytes = concatByteChunks(transfer.chunks, transfer.size);
    this.activeBinaryFileTransfers.delete(frame.requestId);
    this.completedBinaryFileReads.set(frame.requestId, {
      bytes,
      mime: transfer.mime,
      size: transfer.size,
      path: transfer.path,
      kind: binaryFileKind(transfer.mime, transfer.encoding),
      modifiedAt: transfer.modifiedAt,
      revision: transfer.revision,
    });
    this.handleSessionMessage({
      type: "fs.explorer.response",
      payload: {
        cwd: transfer.cwd,
        path: transfer.path,
        mode: "file",
        directory: null,
        file: null,
        error: null,
        requestId: frame.requestId,
      },
    });
  }

  private updateConnectionState(
    next: ConnectionState,
    metadata?: { event: string; reason?: string; reasonCode?: string },
  ): void {
    const previous = this.connectionState;
    this.connectionState = next;
    const reasonFromNext =
      next.status === "disconnected" && typeof next.reason === "string" ? next.reason : null;
    const reason = metadata?.reason ?? reasonFromNext;
    const reasonCode = metadata?.reasonCode ?? toReasonCode(reason);
    this.logger.debug(
      {
        serverId: this.logServerId,
        clientIdHash: this.logClientIdHash,
        from: previous.status,
        to: next.status,
        event: metadata?.event ?? "STATE_UPDATE",
        connectionPath: "direct",
        generation: this.logGeneration,
        reasonCode,
        reason,
      },
      "DaemonClientTransition",
    );
    for (const listener of this.connectionListeners) {
      try {
        listener(next);
      } catch {
        // no-op
      }
    }
  }

  setReconnectEnabled(enabled: boolean): void {
    this.config = { ...this.config, reconnect: { ...this.config.reconnect, enabled } };
    if (!enabled && this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
  }

  private scheduleReconnect(input?: {
    reason?: string;
    event?: string;
    reasonCode?: string;
  }): void {
    this.subscriptionCleanup.reset();
    this.hostStatsInFlight = null;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    const wasDisposed = this.connectionState.status === "disposed";
    const reason = input?.reason;

    if (typeof reason === "string" && reason.trim().length > 0) {
      this.lastErrorValue = reason.trim();
    }

    this.owned.disconnected();
    this.providerSnapshotUpdates.clear();

    // Clear all pending waiters and queued sends since the connection was lost
    // and responses from the previous connection will never arrive.
    this.clearWaiters(new DaemonConnectionError(reason ?? "Connection lost"));
    this.rejectPendingSendQueue(new DaemonConnectionError(reason ?? "Connection lost"));
    this.rejectPingProbe(new DaemonConnectionError(reason ?? "Connection lost"));
    this.terminalStreams.clearSlots();
    this.lastServerInfoMessage = null;

    if (wasDisposed) {
      this.rejectConnect(new Error(reason ?? "Daemon client is disposed"));
      return;
    }
    this.emitDisconnectedStateForReconnect(reason, input);
    if (!this.shouldReconnect || this.config.reconnect?.enabled === false) {
      this.rejectConnect(new Error(reason ?? "Transport disconnected before connect"));
      return;
    }

    this.armReconnectTimer();
  }

  private emitDisconnectedStateForReconnect(
    reason: string | undefined,
    input: { reason?: string; event?: string; reasonCode?: string } | undefined,
  ): void {
    this.updateConnectionState(
      {
        status: "disconnected",
        ...(reason ? { reason } : {}),
      },
      {
        event: input?.event ?? "TRANSPORT_CLOSE",
        ...(reason ? { reason } : {}),
        ...(input?.reasonCode ? { reasonCode: input.reasonCode } : {}),
      },
    );
  }

  private armReconnectTimer(): void {
    const attempt = this.reconnectAttempt;
    const baseDelay = this.config.reconnect?.baseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    const maxDelay = this.config.reconnect?.maxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
    const delay = Math.min(baseDelay * 2 ** attempt, maxDelay);
    this.reconnectAttempt = attempt + 1;
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      if (!this.shouldReconnect) {
        return;
      }
      this.attemptConnect();
    }, delay);
  }

  private resolvePingProbe(): void {
    const receivedAt = perfNow();
    for (const probe of this.pingProbes.values()) {
      clearTimeout(probe.timeoutHandle);
      probe.resolve(receivedAt - probe.startedAt);
    }
    this.pingProbes.clear();
  }

  private rejectPingProbe(error: Error): void {
    for (const probe of this.pingProbes.values()) {
      clearTimeout(probe.timeoutHandle);
      probe.reject(error);
    }
    this.pingProbes.clear();
  }

  private recordLivenessFailure(error: Error): void {
    this.consecutiveLivenessFailures += 1;
    if (this.consecutiveLivenessFailures < LIVENESS_FAILURE_RECONNECT_THRESHOLD) {
      return;
    }
    this.consecutiveLivenessFailures = 0;
    this.lastErrorValue = error.message;
    this.disposeTransport(1000, "Liveness check timed out");
    this.scheduleReconnect({
      reason: error.message,
      event: "LIVENESS_TIMEOUT",
      reasonCode: "liveness_timeout",
    });
  }

  private handleSessionMessage(msg: SessionOutboundMessage): void {
    msg = this.owned.normalize(msg);
    if (
      msg.type === "provider.snapshot.update" &&
      this.config.providerSnapshots !== "wire" &&
      msg.payload.snapshotHash &&
      !msg.payload.compactSnapshot
    ) {
      if (this.owned.owns(msg)) this.providerSnapshotUpdates.receive(msg);
      return;
    }
    this.deliverSessionMessage(msg);
  }

  private deliverSessionMessage(msg: SessionOutboundMessage): void {
    const consumerMessage = normalizeProviderSnapshotUpdateMessage(
      msg,
      this.config.providerSnapshots !== "wire",
    );

    if (consumerMessage.type === "status") {
      const serverInfo = parseServerInfoStatusPayload(consumerMessage.payload);
      if (serverInfo) {
        this.lastServerInfoMessage = serverInfo;
        if (this.connectionState.status === "connecting") {
          this.resetConnectTimeout();
          this.reconnectAttempt = 0;
          this.updateConnectionState({ status: "connected" }, { event: "HELLO_SERVER_INFO" });
          this.startLivenessHeartbeat();
          const restoreStartedAt = Date.now();
          const generation = this.transportGeneration;
          this.owned.restore(serverInfo, {
            ...DEFAULT_CLIENT_CAPABILITIES,
            ...this.config.capabilities,
          });
          this.creations.reconnect();
          void this.owned.whenRestored().then(() => {
            if (!this.isConnected || this.transportGeneration !== generation) return;
            this.logger.info(
              { generation, restoreMs: Date.now() - restoreStartedAt },
              "Business subscriptions restored",
            );
            return this.permissionResponses.reconnect();
          });
          this.flushPendingSendQueue();
          this.resolveConnect();
        }
      }
    }

    if (consumerMessage.type === "agent.permission.resolved")
      this.permissionResponses.confirm(consumerMessage.payload);
    if (
      consumerMessage.type === "agent.stream" &&
      consumerMessage.payload.event.type === "permission_resolved"
    ) {
      const { agentId, event } = consumerMessage.payload;
      this.permissionResponses.confirm({
        agentId,
        requestId: event.requestId,
        resolution: event.resolution,
      });
    }

    if (this.rawMessageListeners.size > 0) {
      for (const handler of this.rawMessageListeners) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const handlers = this.messageHandlers.get(consumerMessage.type);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(consumerMessage);
        } catch {
          // no-op
        }
      }
    }

    const event = this.toEvent(consumerMessage);
    if (event) {
      for (const handler of this.eventListeners) {
        // A throwing subscriber must not skip waiter resolution or reach the
        // transport, which treats handler errors as a failed connection.
        try {
          handler(event);
        } catch (error) {
          this.logger.error({ err: error, eventType: event.type }, "Daemon event handler failed");
        }
      }
    }

    if (
      consumerMessage.type === "workspace.create.update" ||
      consumerMessage.type === "agent.create.update"
    ) {
      if (!consumerMessage.payload.subscriptionId) this.creations.receive(consumerMessage.payload);
    }
    this.resolveWaiters(consumerMessage);
    this.owned.receive(consumerMessage);
  }

  private resolveWaiters(msg: SessionOutboundMessage): void {
    for (const waiter of Array.from(this.waiters)) {
      try {
        const result = waiter.predicate(msg);
        if (result === null) continue;
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) clearTimeout(waiter.timeoutHandle);
        waiter.resolve(result);
      } catch (error) {
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) clearTimeout(waiter.timeoutHandle);
        waiter.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private rejectWaitersForRequestId(requestId: string, error: Error): void {
    for (const waiter of Array.from(this.waiters)) {
      if (waiter.requestId !== requestId) {
        continue;
      }
      this.waiters.delete(waiter);
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(error);
    }
  }

  private clearWaiters(error: Error): void {
    for (const waiter of Array.from(this.waiters)) {
      if (waiter.timeoutHandle) {
        clearTimeout(waiter.timeoutHandle);
      }
      waiter.reject(error);
    }
    this.waiters.clear();
  }

  private toEvent(msg: SessionOutboundMessage): DaemonEvent | null {
    switch (msg.type) {
      case "agent.update":
        return {
          type: "agent.update",
          agentId: msg.payload.kind === "upsert" ? msg.payload.agent.id : msg.payload.agentId,
          payload: msg.payload,
        };
      case "workspace.update":
        return {
          type: "workspace.update",
          workspaceId: msg.payload.kind === "upsert" ? msg.payload.workspace.id : msg.payload.id,
          payload: msg.payload,
        };
      case "project.update":
        return { type: "project.update", payload: msg.payload };
      case "workspace.setup.progress":
        return {
          type: "workspace.setup.progress",
          workspaceId: msg.payload.workspaceId,
          payload: msg.payload,
        };
      case "agent.stream":
        return {
          type: "agent.stream",
          agentId: msg.payload.agentId,
          event: msg.payload.event,
          timestamp: msg.payload.timestamp,
          ...(typeof msg.payload.seq === "number" ? { seq: msg.payload.seq } : {}),
          ...(typeof msg.payload.epoch === "string" ? { epoch: msg.payload.epoch } : {}),
        };
      case "status":
        return { type: "status", payload: msg.payload };
      case "agent.delete.response":
        return { type: "agent.delete.response", agentId: msg.payload.agentId };
      case "agent.permission.request":
        return {
          type: "agent.permission.request",
          agentId: msg.payload.agentId,
          request: msg.payload.request,
        };
      case "agent.permission.resolved":
        return {
          type: "agent.permission.resolved",
          agentId: msg.payload.agentId,
          requestId: msg.payload.requestId,
          resolution: msg.payload.resolution,
        };
      case "provider.snapshot.update":
        return {
          type: "provider.snapshot.update",
          payload: msg.payload,
        };
      default:
        return null;
    }
  }

  private waitForWithCancel<T>(
    predicate: (msg: SessionOutboundMessage) => T | null,
    timeout = 30000,
    options?: WaitOptions,
  ): WaitHandle<T> {
    // Capture stack trace at call site, not inside setTimeout
    const timeoutError = new DaemonConnectionError(
      `Timeout waiting for message (${timeout}ms)`,
      "DAEMON_REQUEST_TIMEOUT",
    );

    let waiter: Waiter<T> | null = null;
    let settled = false;
    let rejectFn: ((error: Error) => void) | null = null;

    const promise = new Promise<T>((resolve, reject) => {
      const wrappedResolve = (value: T) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const wrappedReject = (error: Error) => {
        if (settled) return;
        settled = true;
        if (options?.requestId) this.transport?.forget(options.requestId);
        reject(error);
      };
      rejectFn = wrappedReject;

      const timeoutHandle =
        timeout > 0
          ? setTimeout(() => {
              if (waiter) {
                this.waiters.delete(waiter);
              }
              wrappedReject(timeoutError);
            }, timeout)
          : null;

      waiter = {
        predicate,
        resolve: wrappedResolve,
        reject: wrappedReject,
        timeoutHandle,
        requestId: options?.requestId,
      };
      this.waiters.add(waiter);
    });

    const cancel = (error: Error) => {
      if (settled) {
        return;
      }

      if (waiter) {
        this.waiters.delete(waiter);
        if (waiter.timeoutHandle) {
          clearTimeout(waiter.timeoutHandle);
        }
      }

      if (rejectFn) {
        rejectFn(error);
        return;
      }

      // Extremely unlikely: cancel called before the Promise executor ran.
      queueMicrotask(() => {
        if (!settled && rejectFn) {
          rejectFn(error);
        }
      });
    };

    return { promise, cancel };
  }
}

function resolveAgentConfig(options: CreateAgentRequestOptions): AgentSessionConfig {
  const {
    config,
    provider,
    cwd,
    agentId: _agentId,
    onEvent: _onEvent,
    idempotencyKey: _idempotencyKey,
    clientMessageId: _clientMessageId,
    callerAgentId: _callerAgentId,
    outputSchema: _outputSchema,
    attachments: _attachments,
    worktree: _worktree,
    autoArchive: _autoArchive,
    env: _env,
    workspaceId: _workspaceId,
    initialPrompt: _initialPrompt,
    images: _images,
    git: _git,
    worktreeName: _worktreeName,
    requestId: _requestId,
    labels: _labels,
    ...overrides
  } = options;

  const baseConfig: Partial<AgentSessionConfig> = {
    ...(provider ? { provider } : {}),
    ...(cwd ? { cwd } : {}),
    ...overrides,
  };

  const merged = config ? { ...baseConfig, ...config } : baseConfig;

  if (!merged.provider || !merged.cwd) {
    throw new Error("createAgent requires provider and cwd");
  }

  return {
    ...merged,
    provider: merged.provider,
    cwd: merged.cwd,
  };
}
