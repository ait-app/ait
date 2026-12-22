import { it, expect } from "vitest";
import { linkReferences, itemNumber, repositoryUrl } from "./github-references";
const repo = "https://github.com/ait-app/ait";
it("links prose, including Chinese, to the current repo only", () => {
  const text = "见 #1167、**#1101** 和 4065e7015。";
  expect(linkReferences(text, repo)).toBe(
    "见 [#1167](" +
      repo +
      "/issues/1167)、**[#1101](" +
      repo +
      "/issues/1101)** 和 [4065e7015](" +
      repo +
      "/commit/4065e7015)。",
  );
  expect(linkReferences(text)).toBe(text);
});
it("leaves URLs, links, escapes, colors, other repositories and code intact", () => {
  const text = [
    "foo/bar#23 #ffab123 \\#41 20261222 https://example.org/abcdeff#77",
    "[#11](https://example.org/) `#77`",
    "",
    "```diff",
    "+ #42 4065e7015",
    "```",
  ].join("\n");
  expect(linkReferences(text, repo)).toBe(text);
});
it("limits in-app navigation to matching canonical pull and issue links", () => {
  expect(repositoryUrl(repo + "/pull/7")).toBe(repo);
  expect(itemNumber(repo, repo + "/issues/1101")).toBe(1101);
  expect(itemNumber(repo, repo + "/pull/1167")).toBe(1167);
  expect(itemNumber(repo, repo + "/pull/11#issuecomment-42")).toBeUndefined();
  expect(itemNumber(repo, repo + "-server/issues/2")).toBeUndefined();
});
