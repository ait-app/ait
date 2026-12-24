import { expect, it } from "vitest";
import {
  CheckoutForgeGetCheckDetailsRequestSchema,
  CheckoutGithubChangeRequestSchema,
  PullRequestTimelineResponseSchema,
} from "./messages";
const legacy = {
  url: "https://github.com/a/b/pull/1",
  headSha: "abc",
  baseSha: "def",
  author: "alex",
  updatedAt: "",
  body: "",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  reviewers: {},
  assignees: [],
  labels: [],
  threads: {},
  bots: [],
  issues: [],
};
it("preserves legacy summaries and ignores unknown merge policies", () => {
  for (const summary of [legacy, { ...legacy, merge: { state: "UNKNOWN" } }]) {
    const result = PullRequestTimelineResponseSchema.parse({
      type: "checkout.pr.timeline.response",
      payload: { summary },
    });
    expect(result.payload.summary?.headSha).toBe("abc");
    expect(result.payload.summary?.merge).toBeUndefined();
  }
});
it("preserves the pinned head and method for a GitHub merge", () => {
  const request = {
    type: "checkout.github.change.request",
    requestId: "1",
    cwd: "/repo",
    action: "merge",
    prNumber: 1,
    expectedUrl: legacy.url,
    method: "SQUASH",
    headSha: legacy.headSha,
    headline: "title",
    body: "description",
  };
  for (const update of [
    {},
    { action: "description", originalBody: "before" },
    { action: "labels", addNames: ["a,b"], removeNames: ["c"] },
  ]) {
    const input = { ...request, ...update };
    expect(CheckoutGithubChangeRequestSchema.parse(input)).toEqual(input);
  }
});

it("roundtrips independent job reads and legacy check requests", () => {
  const legacyCheck = {
    type: "checkout.forge.get_check_details.request",
    cwd: "/repo",
    requestId: "r",
    checkRunId: 3,
    workflowRunId: 4,
  };
  for (const extra of [{}, { part: "overview" }, { part: "log" }]) {
    const request = { ...legacyCheck, ...extra };
    expect(CheckoutForgeGetCheckDetailsRequestSchema.parse(request)).toEqual(request);
  }
});
