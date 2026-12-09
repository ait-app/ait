import type { ToolCallDetail } from "@ait/protocol/agent-types";
import { isAitToolName } from "@ait/protocol/tool-name-normalization";
import { countLineDiff, parseUnifiedDiff } from "@/utils/tool-call-parsers";
import { describeToolCall, type ToolCallRun } from "../grouping";

export interface OverviewLineCounts {
  additions: number;
  deletions: number;
}

/** Providers that flatten MCP names (`<server>_<tool>`) report daemon tools with this prefix. */
const DIRECT_AIT_TOOL_PREFIX = "ait_";
const DIRECT_SEARCH_TOOL_SUFFIX_PATTERN = /(?:^|[_.:/])(?:web_search|llm_context)$/;

export interface OverviewSummary {
  editedFileCount: number;
  commandCount: number;
  readFileCount: number;
  searchCount: number;
  otherToolCount: number;
  paseoCallCount: number;
}

export interface OverviewToolCallGroup {
  mode: "overview";
  run: ToolCallRun;
  summary: OverviewSummary;
  isLoading: boolean;
}

function isPaseoCall(name: string, normalizedName: string): boolean {
  return isAitToolName(name) || normalizedName.startsWith(DIRECT_AIT_TOOL_PREFIX);
}

function isSearchCall(name: string): boolean {
  return DIRECT_SEARCH_TOOL_SUFFIX_PATTERN.test(name);
}

export function buildOverviewGroup(run: ToolCallRun): OverviewToolCallGroup {
  const editedFiles = new Set<string>();
  const readFiles = new Set<string>();
  let isLoading = false;
  let commandCount = 0;
  let searchCount = 0;
  let otherToolCount = 0;
  let paseoCallCount = 0;

  for (const call of run.calls) {
    const descriptor = describeToolCall(call);
    const normalizedName = descriptor.name.trim().toLowerCase();
    isLoading ||= descriptor.status === "running" || descriptor.status === "executing";
    if (isPaseoCall(descriptor.name, normalizedName)) {
      paseoCallCount += 1;
    } else if (descriptor.detail.type === "edit" || descriptor.detail.type === "write") {
      editedFiles.add(descriptor.detail.filePath);
    } else if (descriptor.detail.type === "shell") {
      commandCount += 1;
    } else if (descriptor.detail.type === "read") {
      readFiles.add(descriptor.detail.filePath);
    } else if (descriptor.detail.type === "search" || isSearchCall(normalizedName)) {
      searchCount += 1;
    } else {
      otherToolCount += 1;
    }
  }

  const summary = {
    editedFileCount: editedFiles.size,
    commandCount,
    readFileCount: readFiles.size,
    searchCount,
    otherToolCount,
    paseoCallCount,
  };
  return {
    mode: "overview",
    run,
    isLoading,
    summary,
  };
}

/** The line adapters append to a shortened preview (`MARKER` in provider-native `tool_detail.rs`). */
const TRUNCATION_MARKER = "\n[Output truncated; full output remains in the native transcript.]";

/** Text without the trailing truncation marker line, which is not part of the file. */
export function stripTruncationMarker(text: string): string {
  for (const marker of [TRUNCATION_MARKER, "\n[Truncated; full output remains in OMP.]"]) {
    if (text.endsWith(marker)) return text.slice(0, -marker.length);
  }
  return text;
}

function countUnifiedDiff(unifiedDiff: string): OverviewLineCounts {
  const markerText = TRUNCATION_MARKER.slice(1);
  const lines = parseUnifiedDiff(unifiedDiff);
  let additions = 0;
  let deletions = 0;
  let lastAdd = -1;
  let lastRemove = -1;
  lines.forEach((line, index) => {
    if (line.type === "add") {
      additions += 1;
      lastAdd = index;
    } else if (line.type === "remove") {
      deletions += 1;
      lastRemove = index;
    }
  });
  if (lastAdd >= 0 && lines[lastAdd].content.slice(1) === markerText) {
    additions -= 1;
  }
  if (lastRemove >= 0 && lines[lastRemove].content.slice(1) === markerText) {
    deletions -= 1;
  }
  return { additions, deletions };
}

/**
 * Added and removed lines of an edit, as the expanded diff shows them: counted from the unified
 * diff the provider reported, else (also when that diff has no changed line) from the old and new
 * text through `countLineDiff`. The trailing truncation marker line is never counted.
 */
export function overviewEditLineCounts(detail: ToolCallDetail): OverviewLineCounts | null {
  if (detail.type !== "edit") {
    return null;
  }
  if (detail.unifiedDiff) {
    const counts = countUnifiedDiff(detail.unifiedDiff);
    if (counts.additions + counts.deletions > 0) {
      return counts;
    }
  }
  if (detail.oldString === undefined || detail.newString === undefined) {
    return null;
  }
  const counts = countLineDiff(
    stripTruncationMarker(detail.oldString),
    stripTruncationMarker(detail.newString),
  );
  return counts.additions + counts.deletions > 0 ? counts : null;
}
