import type { ToolCallDetail } from "@ait/protocol/agent-types";
import { isAitToolName } from "@ait/protocol/tool-name-normalization";
import { parseUnifiedDiff } from "@/utils/tool-call-parsers";
import { describeToolCall, type ToolCallRun } from "../grouping";

/** The short verb a step row leads with; other calls lead with their tool name. */
export type OverviewStepVerb = "read" | "edit" | "write" | "run" | "search" | "fetch";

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

const STEP_VERB_BY_DETAIL_TYPE: Partial<Record<ToolCallDetail["type"], OverviewStepVerb>> = {
  read: "read",
  edit: "edit",
  write: "write",
  shell: "run",
  search: "search",
  fetch: "fetch",
};

/** Daemon (Ait) calls keep their own name, whatever their detail looks like. */
export function overviewStepVerb(name: string, detail: ToolCallDetail): OverviewStepVerb | null {
  if (isPaseoCall(name, name.trim().toLowerCase())) {
    return null;
  }
  return STEP_VERB_BY_DETAIL_TYPE[detail.type] ?? null;
}

/**
 * Added and removed lines of an edit: counted from the unified diff the provider reported, else
 * from the old and new text with the lines they share at either end set aside. The second count
 * is linear, not a real diff, so a block that moved inside the edit counts as removed and added.
 */
export function overviewEditLineCounts(detail: ToolCallDetail): OverviewLineCounts | null {
  if (detail.type !== "edit") {
    return null;
  }
  if (detail.unifiedDiff) {
    let additions = 0;
    let deletions = 0;
    for (const line of parseUnifiedDiff(detail.unifiedDiff)) {
      if (line.type === "add") additions += 1;
      else if (line.type === "remove") deletions += 1;
    }
    return additions + deletions > 0 ? { additions, deletions } : null;
  }
  if (detail.oldString === undefined || detail.newString === undefined) {
    return null;
  }
  const oldLines = splitLines(detail.oldString);
  const newLines = splitLines(detail.newString);
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const additions = newEnd - start;
  const deletions = oldEnd - start;
  return additions + deletions > 0 ? { additions, deletions } : null;
}

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}
