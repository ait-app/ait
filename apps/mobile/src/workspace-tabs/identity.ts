import type { WorkspaceDraftTabSetup, WorkspaceTabTarget } from "@/workspace-tabs/model";
import { normalizeWorkspaceFileLocation, workspaceFileLocationsEqual } from "@/workspace/file-open";
import { isRecord } from "@/utils/is-record";
import { trimNonEmpty } from "@/utils/string";

export function normalizeWorkspaceTabTarget(
  value: WorkspaceTabTarget | null | undefined,
): WorkspaceTabTarget | null {
  if (!value || typeof value !== "object" || typeof value.kind !== "string") {
    return null;
  }
  if (value.kind === "draft") {
    const draftId = trimNonEmpty(value.draftId);
    if (!draftId) {
      return null;
    }
    const setup = normalizeWorkspaceDraftTabSetup(value.setup);
    return setup ? { kind: "draft", draftId, setup } : { kind: "draft", draftId };
  }
  if (value.kind === "new_tab") {
    return { kind: "new_tab" };
  }
  if (value.kind === "agent") {
    const agentId = trimNonEmpty(value.agentId);
    return agentId ? { kind: "agent", agentId } : null;
  }
  if (value.kind === "provider_subagent") {
    const parentAgentId = trimNonEmpty(value.parentAgentId);
    const subagentId = trimNonEmpty(value.subagentId);
    return parentAgentId && subagentId
      ? { kind: "provider_subagent", parentAgentId, subagentId }
      : null;
  }
  if (value.kind === "file") {
    return normalizeFileTabTarget(value);
  }
  if (value.kind === "working_diff") {
    return normalizeWorkingDiffTabTarget(value);
  }
  if (value.kind === "plugin") {
    return null;
  }
  return normalizeSimpleWorkspaceTabTarget(value);
}

function normalizeSimpleWorkspaceTabTarget(value: WorkspaceTabTarget): WorkspaceTabTarget | null {
  switch (value.kind) {
    case "terminal": {
      const terminalId = trimNonEmpty(value.terminalId);
      return terminalId ? { kind: "terminal", terminalId } : null;
    }
    case "browser": {
      const browserId = trimNonEmpty(value.browserId);
      return browserId ? { kind: "browser", browserId } : null;
    }
    case "changes_tree":
    case "files":
    case "pull_request":
    case "notebook":
      return { kind: value.kind };
    case "bot": {
      // Legacy persisted targets carried botId and list/create views; only settings survives.
      return value.view === "settings" ? { kind: "bot", view: "settings" } : { kind: "bot" };
    }
    case "workspace_manager":
      return value.view === "settings"
        ? { kind: "workspace_manager", view: "settings" }
        : { kind: "workspace_manager" };
    case "schedule": {
      const scheduleId = trimNonEmpty(value.scheduleId);
      const filter =
        value.filter === "paused" || value.filter === "completed" ? { filter: value.filter } : {};
      if (scheduleId)
        return value.view === "edit"
          ? { kind: "schedule", scheduleId, view: "edit", ...filter }
          : { kind: "schedule", scheduleId, ...filter };
      if (value.view === "create") return { kind: "schedule", view: "create", ...filter };
      return { kind: "schedule", view: "list", ...filter };
    }
    case "setup": {
      const workspaceId = trimNonEmpty(value.workspaceId);
      return workspaceId ? { kind: "setup", workspaceId } : null;
    }
    case "turn_file_diff": {
      const path = trimNonEmpty(value.path);
      const agentId = trimNonEmpty(value.agentId);
      const anchorCallId = trimNonEmpty(value.anchorCallId);
      return path && agentId && anchorCallId
        ? { kind: value.kind, path, agentId, anchorCallId }
        : null;
    }
    case "commit_diff": {
      const sha = trimNonEmpty(value.sha);
      return sha ? { kind: "commit_diff", sha } : null;
    }
    default:
      return null;
  }
}

function normalizeWorkspaceDraftTabSetup(value: unknown): WorkspaceDraftTabSetup | undefined {
  const record = isRecord(value) ? value : null;
  if (!record) {
    return undefined;
  }
  const provider = trimNonEmpty(typeof record.provider === "string" ? record.provider : null);
  const cwd = trimNonEmpty(typeof record.cwd === "string" ? record.cwd : null);
  if (!provider || !cwd) {
    return undefined;
  }
  return {
    provider,
    cwd,
    modeId: trimNonEmpty(typeof record.modeId === "string" ? record.modeId : null),
    model: trimNonEmpty(typeof record.model === "string" ? record.model : null),
    thinkingOptionId: trimNonEmpty(
      typeof record.thinkingOptionId === "string" ? record.thinkingOptionId : null,
    ),
    featureValues: isRecord(record.featureValues) ? { ...record.featureValues } : {},
  };
}

export function workspaceTabTargetsEqual(
  left: WorkspaceTabTarget,
  right: WorkspaceTabTarget,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "draft" && right.kind === "draft") {
    return left.draftId === right.draftId && workspaceDraftTabSetupsEqual(left.setup, right.setup);
  }
  if (left.kind === "agent" && right.kind === "agent") {
    return left.agentId === right.agentId;
  }
  if (left.kind === "provider_subagent" && right.kind === "provider_subagent") {
    return left.parentAgentId === right.parentAgentId && left.subagentId === right.subagentId;
  }
  if (left.kind === "terminal" && right.kind === "terminal") {
    return left.terminalId === right.terminalId;
  }
  if (left.kind === "plugin" && right.kind === "plugin") {
    return (
      left.pluginId === right.pluginId &&
      left.panelId === right.panelId &&
      left.context === right.context &&
      (left.context === "workspace" ||
        (right.context === "agent" && left.agentId === right.agentId))
    );
  }
  return secondaryWorkspaceTabTargetsEqual(left, right);
}

function secondaryWorkspaceTabTargetsEqual(
  left: WorkspaceTabTarget,
  right: WorkspaceTabTarget,
): boolean {
  if (left.kind === "browser" && right.kind === "browser") {
    return left.browserId === right.browserId;
  }
  if (left.kind === "file" && right.kind === "file") {
    return workspaceFileLocationsEqual(left, right);
  }
  if (left.kind === "working_diff" && right.kind === "working_diff") {
    return left.focusPath === right.focusPath && left.focusRequestId === right.focusRequestId;
  }
  if (left.kind === "files" && right.kind === "files") {
    return true;
  }
  if (left.kind === "changes_tree" && right.kind === "changes_tree") {
    return true;
  }
  if (left.kind === "pull_request" && right.kind === "pull_request") {
    return true;
  }
  if (left.kind === "notebook" && right.kind === "notebook") {
    return true;
  }
  if (left.kind === "bot" && right.kind === "bot") {
    return left.view === right.view;
  }
  if (left.kind === "workspace_manager" && right.kind === "workspace_manager") {
    return left.view === right.view;
  }
  if (left.kind === "schedule" && right.kind === "schedule") {
    const view = (target: Extract<WorkspaceTabTarget, { kind: "schedule" }>) =>
      target.scheduleId ? (target.view ?? "detail") : target.view === "create" ? "create" : "list";
    return (
      left.scheduleId === right.scheduleId &&
      view(left) === view(right) &&
      (left.filter ?? "upcoming") === (right.filter ?? "upcoming")
    );
  }
  if (left.kind === "setup" && right.kind === "setup") {
    return left.workspaceId === right.workspaceId;
  }
  if (left.kind === "turn_file_diff" && right.kind === "turn_file_diff") {
    return (
      left.agentId === right.agentId &&
      left.path === right.path &&
      left.anchorCallId === right.anchorCallId
    );
  }
  if (left.kind === "commit_diff" && right.kind === "commit_diff") {
    return left.sha === right.sha;
  }
  return false;
}

function workspaceDraftTabSetupsEqual(
  left: WorkspaceDraftTabSetup | undefined,
  right: WorkspaceDraftTabSetup | undefined,
): boolean {
  if (!left || !right) {
    return left === right;
  }
  return (
    left.provider === right.provider &&
    left.cwd === right.cwd &&
    left.modeId === right.modeId &&
    left.model === right.model &&
    left.thinkingOptionId === right.thinkingOptionId &&
    recordsShallowEqual(left.featureValues, right.featureValues)
  );
}

function recordsShallowEqual(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) {
    return false;
  }
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) {
      return false;
    }
  }
  return true;
}

/** Bot, Cron, and notebook tabs exist at most once per workspace, and their tab id is their kind. */
export function isWorkspaceSingletonTabTarget(target: { kind: string }): boolean {
  return (
    target.kind === "bot" ||
    target.kind === "workspace_manager" ||
    target.kind === "schedule" ||
    target.kind === "notebook"
  );
}

export function buildDeterministicWorkspaceTabId(target: WorkspaceTabTarget): string {
  if (target.kind === "new_tab") {
    throw new Error("New tabs do not have deterministic target identities");
  }
  if (target.kind === "draft") {
    return target.draftId;
  }
  if (target.kind === "agent") {
    return `agent_${target.agentId}`;
  }
  if (target.kind === "provider_subagent") {
    return `provider_subagent_${target.parentAgentId.length}_${target.parentAgentId}_${target.subagentId.length}_${target.subagentId}`;
  }
  if (target.kind === "terminal") {
    return `terminal_${target.terminalId}`;
  }
  if (target.kind === "browser") {
    return `browser_${target.browserId}`;
  }
  if (target.kind === "setup") {
    return `setup_${target.workspaceId}`;
  }
  if (target.kind === "turn_file_diff") {
    return `turn_file_diff_${target.agentId.length}_${target.agentId}_${target.path}`;
  }
  if (target.kind === "commit_diff") {
    return `commit_diff_${target.sha}`;
  }
  if (target.kind === "bot") {
    return "bot";
  }
  if (target.kind === "workspace_manager") {
    return "workspace_manager";
  }
  if (target.kind === "schedule") {
    return "schedule";
  }
  if (target.kind === "notebook") {
    return "notebook";
  }
  if (target.kind === "working_diff") {
    return "working_diff";
  }
  if (target.kind === "changes_tree" || target.kind === "files" || target.kind === "pull_request") {
    return target.kind;
  }
  if (target.kind === "plugin") {
    const identity = `${target.pluginId.length}_${target.pluginId}_${target.panelId.length}_${target.panelId}`;
    return target.context === "workspace"
      ? `plugin_workspace_${identity}`
      : `plugin_agent_${identity}_${target.agentId.length}_${target.agentId}`;
  }
  return `file_${target.path}`;
}

function normalizeFileTabTarget(
  value: Extract<WorkspaceTabTarget, { kind: "file" }>,
): WorkspaceTabTarget | null {
  const location = normalizeWorkspaceFileLocation(value);
  return location ? { kind: "file", ...location } : null;
}

function normalizeWorkingDiffTabTarget(
  value: Extract<WorkspaceTabTarget, { kind: "working_diff" }>,
): WorkspaceTabTarget | null {
  const focusPath = trimNonEmpty(value.focusPath)?.replace(/\\/g, "/") ?? null;
  const focusRequestId = normalizePositiveInteger(value.focusRequestId);
  return {
    kind: "working_diff" as const,
    ...(focusPath ? { focusPath } : {}),
    ...(focusRequestId ? { focusRequestId } : {}),
  };
}

function normalizePositiveInteger(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}
