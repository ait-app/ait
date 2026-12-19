import { countCheckPresentations, getChecksOutcome } from "@/git/check-presentation";
import type { PrHint } from "@/git/pr-hint";

export type CheckSummary = {
  completed: number;
  total: number;
} & ({ state: "passed" | "failed" | "running" } | { state: "actionRequired"; count: number });

export type CheckSummaryState = CheckSummary["state"];

/**
 * Failure wins over progress. A run that is half done with one failure already needs the
 * user to open the hover card, and a ring still filling says "wait" — so the moment any
 * check fails the summary is "failed" and the fraction stops mattering.
 *
 * `checks` is the richer source and the only one that can produce a fraction. Forges that
 * report a summary without the individual checks fall back to `checksStatus`, which
 * degrades the ring to empty-or-full rather than dropping the indicator.
 */
export function selectCheckSummary(hint: PrHint | null): CheckSummary | null {
  if (!hint) return null;
  return summarizeChecks(hint.checks) ?? summarizeChecksStatus(hint.checksStatus);
}

/** The pie has four pieces, so a run reports progress in quarters. */
const PIE_PIECES = 4;

/**
 * How much of the pie is filled, as a fraction, snapped down to a quarter. Rounding down
 * rather than to nearest means the indicator never claims a check finished that hasn't —
 * nine of ten reads as three quarters, and only the tenth closes the circle.
 */
export function toFilledQuarters(summary: CheckSummary): number {
  if (summary.total === 0) return 0;
  return Math.floor((summary.completed / summary.total) * PIE_PIECES) / PIE_PIECES;
}

function summarizeChecks(checks: PrHint["checks"]): CheckSummary | null {
  if (!checks || checks.length === 0) return null;

  const counts = countCheckPresentations(checks);
  const total = checks.length;
  switch (getChecksOutcome(counts, total)) {
    case "actionRequired":
      return {
        state: "actionRequired",
        count: counts.actionRequired,
        completed: total - counts.pending - counts.actionRequired,
        total,
      };
    case "failure":
      return { state: "failed", completed: total, total };
    case "pending":
      return { state: "running", completed: total - counts.pending, total };
    case "success":
      return { state: "passed", completed: total, total };
    case "none":
      return null;
  }
}

function summarizeChecksStatus(checksStatus: PrHint["checksStatus"]): CheckSummary | null {
  switch (checksStatus) {
    case "success":
      return { state: "passed", completed: 1, total: 1 };
    case "failure":
      return { state: "failed", completed: 1, total: 1 };
    case "pending":
      return { state: "running", completed: 0, total: 1 };
    default:
      return null;
  }
}
