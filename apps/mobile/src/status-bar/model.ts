import type { HostSnapshot } from "@ait/protocol/host-monitor";
import type { WorkspaceStateBucket } from "@ait/protocol/agent-state-bucket";
import { classifyCheck, type PresentableCheck } from "@/git/check-presentation";
import type { StatusBarUsageMode } from "./items";

/** How many titles a tasks hover card lists before it stops. */
export const TASK_TITLE_LIMIT = 3;

export interface TaskLike {
  bucket: WorkspaceStateBucket;
  title: string;
}

export interface TaskGroupCount {
  count: number;
  /** The first few titles, for the hover card. */
  titles: string[];
}

export interface StatusBarTaskCounts {
  running: TaskGroupCount;
  /** Waiting on the user: finished work to look at, or a question to answer. */
  attention: TaskGroupCount;
  failed: TaskGroupCount;
}

function emptyGroup(): TaskGroupCount {
  return { count: 0, titles: [] };
}

function add(group: TaskGroupCount, title: string): void {
  group.count += 1;
  if (group.titles.length < TASK_TITLE_LIMIT) group.titles.push(title);
}

/**
 * Counts root tasks by their raw bucket. The board's lanes merge attention and failed into one
 * "review" lane; the bar keeps them apart, since a failure wants a different look than a result.
 */
export function countStatusBarTasks(tasks: readonly TaskLike[]): StatusBarTaskCounts {
  const counts = { running: emptyGroup(), attention: emptyGroup(), failed: emptyGroup() };
  for (const task of tasks) {
    if (task.bucket === "running") add(counts.running, task.title);
    else if (task.bucket === "attention" || task.bucket === "needs_input")
      add(counts.attention, task.title);
    else if (task.bucket === "failed") add(counts.failed, task.title);
  }
  return counts;
}

export interface StatusBarDensity {
  usageMode: Exclude<StatusBarUsageMode, "auto">;
  disk: boolean;
  sync: boolean;
}

/** Automatic mode hides the meters below this width. */
export const USAGE_METERS_MIN_WIDTH = 860;
/** Below this width disk and ahead/behind go too. The branch name truncates on its own. */
export const SECONDARY_ITEMS_MIN_WIDTH = 640;

/** What fits in a bar this wide. Before the first layout it assumes everything does. */
export function resolveStatusBarDensity(
  width: number | null,
  usageMode: StatusBarUsageMode,
): StatusBarDensity {
  const automatic = width === null || width >= USAGE_METERS_MIN_WIDTH ? "both" : "percent";
  const secondary = width === null || width >= SECONDARY_ITEMS_MIN_WIDTH;
  return {
    usageMode: usageMode === "auto" ? automatic : usageMode,
    disk: secondary,
    sync: secondary,
  };
}

export interface NamedCheck extends PresentableCheck {
  name: string;
}

export type PrCheckSummary =
  | { kind: "none" }
  | { kind: "passed"; total: number }
  | { kind: "failed"; failed: number; passed: number; names: string[] }
  | { kind: "pending"; pending: number; passed: number };

/**
 * One answer for a change request's checks: any failure wins, then anything still running, then
 * all passed. Skipped and cancelled checks are left out, as the PR panel leaves them out. A forge
 * that reports a roll-up without the individual checks answers from the roll-up.
 */
export function summarizePrChecks(
  checks: readonly NamedCheck[] | undefined,
  checksStatus?: "none" | "pending" | "success" | "failure",
): PrCheckSummary {
  let passed = 0;
  let pending = 0;
  const failedNames: string[] = [];
  for (const check of checks ?? []) {
    const presentation = classifyCheck(check);
    if (presentation === "ignored") continue;
    if (presentation === "failure") failedNames.push(check.name);
    else if (presentation === "success" || presentation === "warning") passed += 1;
    else pending += 1;
  }
  if (failedNames.length > 0)
    return { kind: "failed", failed: failedNames.length, passed, names: failedNames };
  if (pending > 0) return { kind: "pending", pending, passed };
  if (passed > 0) return { kind: "passed", total: passed };
  if (checksStatus === "failure") return { kind: "failed", failed: 0, passed: 0, names: [] };
  if (checksStatus === "pending") return { kind: "pending", pending: 0, passed: 0 };
  if (checksStatus === "success") return { kind: "passed", total: 0 };
  return { kind: "none" };
}

export type HostDisk = HostSnapshot["disks"][number];

/** The disk the host details call the system disk: the root mount, else the first one listed. */
export function systemDisk(snapshot: HostSnapshot | undefined): HostDisk | null {
  if (!snapshot) return null;
  return snapshot.disks.find((disk) => disk.mount === "/") ?? snapshot.disks[0] ?? null;
}

export function diskUsedPercent(disk: HostDisk | null): number | null {
  if (!disk || disk.totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, (1 - disk.availableBytes / disk.totalBytes) * 100));
}

/** The host details paint CPU at or above this in the danger colour; the bar matches. */
export const CPU_ALERT_PERCENT = 90;

export function isCpuAlert(cpuPercent: number | null): boolean {
  return cpuPercent !== null && cpuPercent >= CPU_ALERT_PERCENT;
}

/** A pin can fall back to the full window name. Only put durations in the bar. */
export function usagePeriodLabel(shortLabel: string): string | null {
  if (shortLabel === "wk" || shortLabel === "7d" || /^Weekly(?: · |$)/.test(shortLabel)) {
    return "1w";
  }
  return /^\d{1,3}[mhdw]$/.test(shortLabel) ? shortLabel : null;
}

/** Only these tones colour a usage meter in the bar; the rest stay quiet. */
export function usageToneEmphasis(tone: string): "warning" | "danger" | null {
  return tone === "warning" || tone === "danger" ? tone : null;
}
