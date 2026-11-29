import { describe, expect, it } from "vitest";
import { getPullRequestIdentity, resolvePullRequestContentState } from "./state";

describe("pull request panel", () => {
  it("resolves a manually opened panel without a pull request to the empty state", () => {
    expect(resolvePullRequestContentState({ data: null, error: null, isLoading: false })).toBe(
      "empty",
    );
  });

  it("uses the canonical URL as the stable detected pull request identity", () => {
    expect(
      getPullRequestIdentity({
        forge: "github",
        number: 42,
        url: "https://github.com/getpaseo/paseo/pull/42",
        title: "PR panel",
        state: "open",
        baseRefName: "main",
        headRefName: "feature",
        isMerged: false,
        isDraft: false,
        mergeable: "MERGEABLE",
        checks: [],
      }),
    ).toBe("url:https://github.com/getpaseo/paseo/pull/42");
  });

  it("does not manufacture an identity while detection has no result", () => {
    expect(getPullRequestIdentity(null)).toBeNull();
  });

  it("identifies a pull request without a URL by its repository and number", () => {
    const status = {
      forge: "github",
      number: 42,
      url: "  ",
      title: "PR panel",
      state: "open",
      baseRefName: "main",
      headRefName: "feature",
      isMerged: false,
      isDraft: false,
      mergeable: "MERGEABLE",
      checks: [],
    } as unknown as Parameters<typeof getPullRequestIdentity>[0];

    expect(getPullRequestIdentity({ ...status!, repoOwner: "getpaseo", repoName: "paseo" })).toBe(
      "repo:github:getpaseo/paseo#42",
    );
    expect(getPullRequestIdentity(status)).toBe("repo:github:/#42");
  });

  it("has no identity for a pull request with neither URL nor number", () => {
    const status = { forge: "github", url: "" } as unknown as Parameters<
      typeof getPullRequestIdentity
    >[0];

    expect(getPullRequestIdentity(status)).toBeNull();
  });

  it("prefers loaded data, then the error, then loading", () => {
    const error = new Error("boom");

    expect(resolvePullRequestContentState({ data: {}, error, isLoading: true })).toBe("ready");
    expect(resolvePullRequestContentState({ data: null, error, isLoading: true })).toBe("error");
    expect(resolvePullRequestContentState({ data: null, error: null, isLoading: true })).toBe(
      "loading",
    );
  });
});
