import {
  classifyCheck,
  countCheckPresentations,
  getChecksOutcome,
  type CheckPresentation,
  type ChecksOutcome,
} from "@/git/check-presentation";
import type { PrPaneCheck } from "./data";

/**
 * The order the checks section reads in: what the user can act on, then what they are
 * waiting on, then what needs no attention. Skipped trails everything because it is the
 * only status that says nothing about whether the run is going well.
 */
const PRESENTATION_ORDER = [
  "actionRequired",
  "warning",
  "failure",
  "pending",
  "manual",
  "success",
  "ignored",
] as const satisfies readonly CheckPresentation[];

/** How each status reads inside a count phrase: "2 failing", "4 in progress". */
const PRESENTATION_NOUN: Record<CheckPresentation, string> = {
  actionRequired: "needs action",
  warning: "warning",
  failure: "failing",
  pending: "in progress",
  manual: "manual",
  success: "successful",
  ignored: "skipped",
};

const OUTCOME_HEADLINE: Record<ChecksOutcome, string> = {
  actionRequired: "Some checks need your attention",
  failure: "Some checks were not successful",
  pending: "Some checks haven't completed yet",
  success: "All checks have passed",
  none: "No checks",
};

export interface ChecksCountPart {
  status: CheckPresentation;
  count: number;
  /** e.g. "2 failing" */
  text: string;
}

export interface ChecksGroup {
  status: CheckPresentation;
  /** e.g. "2 failing checks" */
  label: string;
  checks: readonly PrPaneCheck[];
}

export interface ChecksSummary {
  outcome: ChecksOutcome;
  /** e.g. "Some checks were not successful" */
  headline: string;
  /** The count phrases behind `detail`, kept apart so the header can label each one. */
  parts: readonly ChecksCountPart[];
  /** The noun closing the detail line — "checks", or "check" for a run of one. */
  countNoun: string;
  /** The whole line: "2 failing, 4 in progress, 1 successful checks". Empty with no checks. */
  detail: string;
  total: number;
  /** Non-empty groups only, in `STATUS_ORDER`. */
  groups: readonly ChecksGroup[];
}

/**
 * Reduces a change request's checks to everything the checks section renders, so the
 * header, the ring, and the grouped list all read from one derivation instead of each
 * filtering the array again with its own idea of what counts.
 */
export function summarizeChecks(checks: readonly PrPaneCheck[]): ChecksSummary {
  const groups: ChecksGroup[] = [];
  const parts: ChecksCountPart[] = [];

  for (const status of PRESENTATION_ORDER) {
    const matching = checks.filter((check) => classifyCheck(check) === status);
    if (matching.length === 0) {
      continue;
    }
    groups.push({
      status,
      label: `${matching.length} ${PRESENTATION_NOUN[status]} ${countNoun(matching.length)}`,
      checks: matching,
    });
    parts.push({
      status,
      count: matching.length,
      text: `${matching.length} ${PRESENTATION_NOUN[status]}`,
    });
  }

  const outcome = getChecksOutcome(countCheckPresentations(checks), checks.length);
  const noun = countNoun(checks.length);
  return {
    outcome,
    headline: OUTCOME_HEADLINE[outcome],
    parts,
    countNoun: noun,
    detail: parts.length === 0 ? "" : `${parts.map((part) => part.text).join(", ")} ${noun}`,
    total: checks.length,
    groups,
  };
}

function countNoun(count: number): string {
  return count === 1 ? "check" : "checks";
}
