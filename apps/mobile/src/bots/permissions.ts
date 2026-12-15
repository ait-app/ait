import type { BotPermissions, BotToolGroup } from "@ait/protocol/bot/types";
import type { BotSessionSupport, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import { getUnattendedModeId } from "@ait/protocol/provider-manifest";

const DEFAULT_GROUPS: BotToolGroup[] = [
  "observe",
  "create_agents",
  "manage_agents",
  "stop",
  "schedules",
];
/** COMPAT(botPermissionGroups): defaults of hosts with the single `agents` group. */
const LEGACY_DEFAULT_GROUPS: BotToolGroup[] = ["observe", "agents", "stop", "schedules"];

/** A named set of tool groups; `custom` is any set that matches none of them. */
export type BotPermissionLevel = "observe" | "assistant" | "manager" | "custom";
export type BotPresetLevel = Exclude<BotPermissionLevel, "custom">;

export const BOT_PRESET_LEVELS: readonly BotPresetLevel[] = ["observe", "assistant", "manager"];

/**
 * Groups each preset grants. `assistant` is the default profile, so Bots that were never edited
 * read as Assistant. Terminals are in no preset: they can only be turned on one by one.
 */
function presetGroups(level: BotPresetLevel, legacyGroups: boolean): BotToolGroup[] {
  const assistant = legacyGroups ? LEGACY_DEFAULT_GROUPS : DEFAULT_GROUPS;
  if (level === "observe") return ["observe"];
  if (level === "assistant") return [...assistant];
  return legacyGroups ? [...assistant, "scripts"] : [...assistant, "create_workspaces", "scripts"];
}

/** The groups a profile grants as this client shows them; retired `agents` counts as both. */
function shownGroups(groups: readonly BotToolGroup[], legacyGroups: boolean): Set<BotToolGroup> {
  const shown = new Set<BotToolGroup>(["observe"]);
  for (const group of groups) {
    if (group === "workspaces") continue;
    if (group === "agents" && !legacyGroups) {
      shown.add("create_agents");
      shown.add("manage_agents");
    } else shown.add(group);
  }
  return shown;
}

/** The preset a profile's groups match exactly, or `custom`. Modes do not take part. */
export function botPermissionLevel(
  permissions: BotPermissions,
  legacyGroups = false,
): BotPermissionLevel {
  const shown = shownGroups(permissions.groups, legacyGroups);
  return (
    BOT_PRESET_LEVELS.find((level) => {
      const groups = presetGroups(level, legacyGroups);
      return groups.length === shown.size && groups.every((group) => shown.has(group));
    }) ?? "custom"
  );
}

/**
 * Apply a preset's groups. A preset that lets the Bot start Agents also fills each ready
 * provider's default attended mode when the profile allows no provider yet, so it works at once.
 */
export function applyBotPermissionLevel(
  permissions: BotPermissions,
  level: BotPresetLevel,
  providers: ProviderSnapshotEntry[],
  legacyGroups = false,
): BotPermissions {
  const groups = presetGroups(level, legacyGroups);
  const modes =
    level !== "observe" && Object.keys(permissions.modes).length === 0
      ? defaultBotPermissions(providers, legacyGroups).modes
      : permissions.modes;
  return { groups, modes };
}

/**
 * Default profile: default groups and, per ready provider, its default attended mode. Workspace
 * creation stays off until the user turns it on.
 */
export function defaultBotPermissions(
  providers: ProviderSnapshotEntry[],
  legacyGroups = false,
): BotPermissions {
  const modes: Record<string, string[]> = {};
  for (const entry of providers) {
    if (entry.status !== "ready" || !entry.enabled) continue;
    const mode = defaultAgentMode(entry);
    if (mode) modes[entry.provider] = [mode];
  }
  return { groups: [...(legacyGroups ? LEGACY_DEFAULT_GROUPS : DEFAULT_GROUPS)], modes };
}

/** The provider's default mode, or its first attended one when the default is unattended. */
export function defaultAgentMode(entry: ProviderSnapshotEntry): string | undefined {
  const unattended = getUnattendedModeId(entry.provider);
  const attended = (entry.modes ?? []).filter((mode) => mode.id !== unattended);
  return (attended.find((mode) => mode.id === entry.defaultModeId) ?? attended[0])?.id;
}

export type BotSessionNote =
  | "instructionsInInput"
  | "noReadOnlyMode"
  | "toolsNeedApproval"
  | "noAitTools";

/** Capability notes for the Bot's own provider; empty for full support or unknown (old host). */
export function botSessionNotes(support: BotSessionSupport | undefined): BotSessionNote[] {
  if (!support) return [];
  const notes: BotSessionNote[] = [];
  if (support.instructions === "turn_prefix") notes.push("instructionsInInput");
  if (support.readOnlyMode === null) notes.push("noReadOnlyMode");
  if (!support.aitTools) notes.push("noAitTools");
  else if (!support.toolPreapproval) notes.push("toolsNeedApproval");
  return notes;
}
