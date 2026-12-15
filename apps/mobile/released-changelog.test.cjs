const assert = require("node:assert/strict");
const test = require("node:test");
const { releasedChangelog } = require("./released-changelog.cjs");

test("bundled changelog drops only the Unreleased section", () => {
  const markdown = [
    "# Ait changelog",
    "",
    "## Unreleased",
    "",
    "- Not shipped yet.",
    "```md",
    "## 9.9.9 - inside a fence",
    "```",
    "",
    "## 0.3.17 - 2026-12-14",
    "",
    "- Shipped.",
    "",
    "## 0.3.16 - 2026-12-13",
    "",
    "- Also shipped.",
  ].join("\n");
  assert.equal(
    releasedChangelog(markdown),
    [
      "# Ait changelog",
      "",
      "## 0.3.17 - 2026-12-14",
      "",
      "- Shipped.",
      "",
      "## 0.3.16 - 2026-12-13",
      "",
      "- Also shipped.",
    ].join("\n"),
  );
});

test("a changelog without an Unreleased section is unchanged", () => {
  const markdown = "# Ait changelog\n\n## 0.3.17 - 2026-12-14\n\n- Shipped.\n";
  assert.equal(releasedChangelog(markdown), markdown);
});

test("unreleased notes never change the bundled text", () => {
  const released = "\n## 0.3.17 - 2026-12-14\n\n- Shipped.\n";
  assert.equal(
    releasedChangelog(`# Ait changelog\n\n## Unreleased\n\n- One.${released}`),
    releasedChangelog(`# Ait changelog\n\n## Unreleased\n\n- One.\n- Two.${released}`),
  );
});
