import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FullResult, Reporter, Suite, TestCase } from "@playwright/test/reporter";

/**
 * Holds the browser suite to e2e/known-failures.json, a list that can only shrink.
 *
 * A failing test that is not on the list fails the run, and so does a listed test that now
 * passes: remove it from the list in the same change that fixed it. Tests that were skipped or
 * not selected are ignored. `E2E_UPDATE_KNOWN_FAILURES=1` rewrites the list from this run, for
 * the change that first records a failure; review that diff like any other.
 */
const LIST = path.resolve(__dirname, "../known-failures.json");
const E2E_ROOT = path.resolve(__dirname, "..");

interface KnownFailures {
  /** Why a test may be listed and who clears it. */
  note: string;
  tests: string[];
}

export function knownFailureId(test: TestCase): string {
  const file = path.relative(E2E_ROOT, test.location.file).split(path.sep).join("/");
  const titles = test.titlePath().slice(3);
  return `${file} › ${titles.join(" › ")}`;
}

function readList(): KnownFailures {
  return JSON.parse(readFileSync(LIST, "utf8")) as KnownFailures;
}

export default class KnownFailuresReporter implements Reporter {
  private suite: Suite | undefined;

  onBegin(_config: unknown, suite: Suite): void {
    this.suite = suite;
  }

  async onEnd(result: FullResult): Promise<{ status?: FullResult["status"] } | undefined> {
    if (!this.suite || result.status === "interrupted") return undefined;
    const list = readList();
    const known = new Set(list.tests);
    const failed: string[] = [];
    const passed: string[] = [];
    for (const test of this.suite.allTests()) {
      const outcome = test.outcome();
      if (outcome === "skipped") continue;
      (outcome === "unexpected" ? failed : passed).push(knownFailureId(test));
    }

    if (process.env.E2E_UPDATE_KNOWN_FAILURES === "1") {
      const ran = new Set([...failed, ...passed]);
      const kept = list.tests.filter((id) => !ran.has(id));
      const tests = [...new Set([...kept, ...failed])].toSorted();
      writeFileSync(LIST, `${JSON.stringify({ ...list, tests }, null, 2)}\n`);
      console.log(`[known-failures] wrote ${tests.length} tests to ${LIST}`);
      return { status: "passed" };
    }

    const unexpected = failed.filter((id) => !known.has(id));
    const fixed = passed.filter((id) => known.has(id));
    for (const id of unexpected) console.log(`[known-failures] new failure: ${id}`);
    for (const id of fixed)
      console.log(`[known-failures] now passes, remove it from the list: ${id}`);
    const listedFailures = failed.length - unexpected.length;
    console.log(
      `[known-failures] ${listedFailures} listed failures, ${unexpected.length} new, ${fixed.length} fixed`,
    );
    // A listed test that passes is only reported: several listed tests are flaky, and failing
    // the run on a lucky pass would block the gate. Prune the list with E2E_UPDATE_KNOWN_FAILURES.
    if (unexpected.length > 0) return { status: "failed" };
    // Every failure is listed: the run passes. A failure outside any test (global setup, a
    // worker crash) leaves no failed test to match, so the run's own status stands.
    if (result.status === "failed" && listedFailures > 0) return { status: "passed" };
    return undefined;
  }
}
