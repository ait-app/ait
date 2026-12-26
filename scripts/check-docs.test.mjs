import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  LEGACY_DUPLICATE_NUMBERS,
  checkDecisions,
  checkPullRequest,
  governing,
  indexIntroduction,
  parseFrontMatter,
  readDecisions,
  renderIndex,
  repositoryPath,
} from "./adr.mjs";
import {
  checkCurrentGuides,
  checkDocumentationLayout,
  checkDocumentationLinks,
} from "./check-docs.mjs";

test("checks local links and images without interpreting examples or remote URLs", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "ait-doc-links-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "guide"));
  writeFileSync(path.join(root, "guide", "present file.md"), "# Present");
  const file = path.join(root, "README.md");
  writeFileSync(
    file,
    [
      "[Present](guide/present%20file.md#present)",
      "[Directory](guide)",
      "[External](https://example.com/missing.md)",
      "[Anchor](#heading)",
      "```markdown\n[Example](missing-example.md)\n```",
      "[Missing](missing.md)",
      "![Missing image](missing.png)",
    ].join("\n"),
  );
  assert.deepEqual(checkDocumentationLinks([file]), [
    `${file}: missing local link missing.md`,
    `${file}: missing local link missing.png`,
  ]);
  assert.deepEqual(
    checkDocumentationLinks([file], () => "[Only what the reader returns](guide)"),
    [],
  );
});

test("the docs navigation links no ADR and docs/reports holds only its README", () => {
  const navigation = [
    "- [ADR 分类索引](decisions/README.md)",
    "- [Provider 规格](architecture/provider.md#测试归属)",
    "- [Readback](decisions/providers/adr-237-opencode-child-terminal-readback.md)：detail",
  ].join("\n");
  assert.deepEqual(checkDocumentationLayout({ navigation, reports: ["README.md", "run.md"] }), [
    "docs/README.md: links ADR decisions/providers/adr-237-opencode-child-terminal-readback.md; link the spec or operations page, or decisions/README.md",
    "docs/reports/run.md: put verification evidence in the PR description",
  ]);
  assert.deepEqual(checkDocumentationLayout({ navigation: "", reports: ["README.md"] }), []);
});

function decisionTree(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "ait-adr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(root, "docs", "decisions", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return root;
}

const adr = (number, fields, title = `ADR-${number}：Title`) =>
  `---\n${fields}\n---\n\n# ${title}\n\n## 背景\n`;
const accepted = (number, extra = "") =>
  adr(
    number,
    `id: ADR-${number}\nstatus: accepted\ndate: 2026-11-10\n${extra}paths:\n  - crates/bot`,
  );
const ownedPaths = (owned) => owned === "crates/bot";

test("parses block and flow lists, including flow lists the formatter wraps", () => {
  const parsed = parseFrontMatter(
    '---\nid: ADR-001\namends:\n  - "bot/adr-001-a.md"\npaths:\n  [crates/bot, apps/mobile]\n---\n\n# x',
  );
  assert.deepEqual(parsed.fields, {
    id: "ADR-001",
    amends: ["bot/adr-001-a.md"],
    paths: ["crates/bot", "apps/mobile"],
  });
  assert.deepEqual(parsed.problems, []);
  assert.equal(parseFrontMatter("# ADR-001：No metadata"), null);
});

test("ADR metadata needs known statuses, required fields, real targets and owning paths", (t) => {
  const root = decisionTree(t, {
    "bot/adr-300-good.md": accepted("300", "amends:\n  - bot/adr-301-bad.md\n"),
    "bot/adr-301-bad.md": adr(
      "301",
      "id: ADR-301\nstatus: Accepted\ndate: 2026-13-01\nsupersedes:\n  - bot/adr-999-gone.md\npaths:\n  - crates/missing",
    ),
    "bot/adr-302-partial.md": adr("302", "id: ADR-303\nstatus: accepted"),
    "bot/adr-303-plain.md": "# ADR-303：Old header style\n\n- 状态：接受\n",
  });
  const problems = checkDecisions(readDecisions(root), { exists: ownedPaths });
  const decisions = "docs/decisions/bot";
  assert.deepEqual(problems, [
    `${decisions}/adr-303-plain.md: missing front matter`,
    `${decisions}/adr-302-partial.md: missing required field date`,
    `${decisions}/adr-302-partial.md: missing required field paths`,
    `${decisions}/adr-302-partial.md: id ADR-303 does not match file number 302`,
    `${decisions}/adr-301-bad.md: status Accepted is not one of proposed, accepted, superseded, withdrawn`,
    `${decisions}/adr-301-bad.md: date 2026-13-01 is not YYYY-MM-DD`,
    `${decisions}/adr-301-bad.md: path crates/missing does not exist`,
    `${decisions}/adr-301-bad.md: supersedes target bot/adr-999-gone.md does not exist`,
  ]);
});

test("superseded status and supersedes links must agree", (t) => {
  const root = decisionTree(t, {
    "bot/adr-300-old.md": accepted("300"),
    "bot/adr-301-new.md": accepted("301", "supersedes:\n  - bot/adr-300-old.md\n"),
    "bot/adr-302-orphan.md": adr(
      "302",
      "id: ADR-302\nstatus: superseded\ndate: 2026-11-10\npaths:\n  - crates/bot",
    ),
  });
  assert.deepEqual(checkDecisions(readDecisions(root), { exists: ownedPaths }), [
    "docs/decisions/bot/adr-302-orphan.md: status is superseded but no ADR lists it in supersedes",
    "docs/decisions/bot/adr-300-old.md: superseded by bot/adr-301-new.md but status is accepted",
  ]);
});

test("only the recorded legacy numbers may repeat, and only twice", (t) => {
  assert.equal(LEGACY_DUPLICATE_NUMBERS.size, 16);
  const root = decisionTree(t, {
    "bot/adr-074-a.md": accepted("074"),
    "daemon/adr-074-b.md": accepted("074"),
    "bot/adr-180-a.md": accepted("180"),
    "daemon/adr-180-b.md": accepted("180"),
    "providers/adr-180-c.md": accepted("180"),
    "bot/adr-300-a.md": accepted("300"),
    "clients/adr-300-b.md": accepted("300"),
  });
  assert.deepEqual(checkDecisions(readDecisions(root), { exists: ownedPaths }), [
    "docs/decisions: ADR-300 is used by 2 files (bot/adr-300-a.md, clients/adr-300-b.md); each ADR needs its own number",
    "docs/decisions: ADR-180 is used by 3 files (bot/adr-180-a.md, daemon/adr-180-b.md, providers/adr-180-c.md); each ADR needs its own number",
  ]);
});

test("the index keeps its introduction and annotates relations", (t) => {
  const root = decisionTree(t, {
    "bot/adr-300-old.md": adr(
      "300",
      "id: ADR-300\nstatus: superseded\ndate: 2026-11-01\npaths:\n  - crates/bot",
    ),
    "bot/adr-301-base.md": accepted("301"),
    "bot/adr-302-new.md": accepted(
      "302",
      "supersedes:\n  - bot/adr-300-old.md\namends:\n  - bot/adr-301-base.md\n",
    ),
  });
  const decisions = readDecisions(root);
  const index = renderIndex(decisions, "# Index\n\nIntro.\n\n## Bot\n\n- stale\n");
  assert.match(
    index,
    /^# Index\n\nIntro\.\n\n## Bot\n\n- \[ADR-302：Title\]\(bot\/adr-302-new\.md\)\n/,
  );
  assert.match(index, /\(bot\/adr-301-base\.md\)（经 \[ADR-302\]\(bot\/adr-302-new\.md\) 修订）/);
  assert.match(index, /\(bot\/adr-300-old\.md\)（已由 \[ADR-302\]\(bot\/adr-302-new\.md\) 取代）/);
  assert.equal(renderIndex(decisions, index), index);
  assert.equal(indexIntroduction(index), "# Index\n\nIntro.\n\n");
  assert.equal(indexIntroduction("# Index\n"), "# Index\n");
});

test("a pull request numbers its new ADR after itself and leaves the index sections alone", (t) => {
  const root = decisionTree(t, {
    "bot/adr-074-a.md": accepted("074"),
    "daemon/adr-074-b.md": accepted("074"),
    "bot/adr-300-renamed.md": accepted("300"),
    "clients/adr-301-moved.md": accepted("301"),
    "bot/adr-302-next-free-number.md": accepted("302"),
    "providers/adr-074-c.md": accepted("074"),
    "bot/adr-950-new.md": accepted("950"),
  });
  const decisions = readDecisions(root);
  const baseFiles = [
    "README.md",
    "bot/adr-074-a.md",
    "daemon/adr-074-b.md",
    "bot/adr-300-old-name.md",
    "bot/adr-301-moved.md",
  ];
  const baseIndex = "# Index\n\nIntro.\n\n## Bot\n\n- base\n";
  const check = (overrides) =>
    checkPullRequest({
      decisions,
      baseFiles,
      index: baseIndex,
      baseIndex,
      pullNumber: 950,
      ...overrides,
    });
  assert.deepEqual(check(), [
    "docs/decisions/bot/adr-302-next-free-number.md: a new ADR takes the number of the pull request that adds it; renumber it to ADR-950 (file name, id, title and references)",
    "docs/decisions/providers/adr-074-c.md: a new ADR takes the number of the pull request that adds it; renumber it to ADR-950 (file name, id, title and references)",
  ]);
  assert.deepEqual(
    check({ pullNumber: 302 }).map((problem) => problem.split(":")[0]),
    ["docs/decisions/bot/adr-950-new.md", "docs/decisions/providers/adr-074-c.md"],
  );
  assert.deepEqual(
    check({
      decisions: decisions.filter((decision) => !["302", "074"].includes(decision.number)),
      index: "# Index\n\nA reworded introduction.\n\n## Bot\n\n- base\n",
    }),
    [],
  );
  assert.deepEqual(check({ decisions: [], index: renderIndex(decisions, baseIndex) }), [
    "docs/decisions/README.md: the index is regenerated on main after the merge; restore everything below its introduction from the base branch",
  ]);
});

test("governing ADRs match by path prefix in both directions and skip replaced ones", (t) => {
  const root = decisionTree(t, {
    "bot/adr-300-old.md": adr(
      "300",
      "id: ADR-300\nstatus: superseded\ndate: 2026-11-01\npaths:\n  - crates/bot",
    ),
    "bot/adr-301-new.md": accepted("301", "supersedes:\n  - bot/adr-300-old.md\n"),
    "clients/adr-302-app.md": adr(
      "302",
      "id: ADR-302\nstatus: accepted\ndate: 2026-11-10\npaths:\n  - apps/mobile/src/bots",
    ),
  });
  const decisions = readDecisions(root);
  const files = (target, options) => governing(decisions, target, options).map((d) => d.file);
  assert.deepEqual(files("crates/bot/src/lib.rs"), ["bot/adr-301-new.md"]);
  assert.deepEqual(files("crates/bot", { all: true }), [
    "bot/adr-301-new.md",
    "bot/adr-300-old.md",
  ]);
  assert.deepEqual(files("apps/mobile"), ["clients/adr-302-app.md"]);
  assert.deepEqual(files("crates/botanist"), []);
  assert.equal(repositoryPath("./crates/bot/", { cwd: root, root }), "crates/bot");
});

test("guide links follow nested paths, Unicode headings and duplicate suffixes", () => {
  const guides = new Map([
    ["README.md", "[guide](operations/a.md#%E4%B8%BB%E6%9C%BA-api-1)"],
    ["operations/a.md", "## 主机 API\n## 主机 API\n[local](#主机-api)\n[other](../policy/b.md#ok)"],
    ["policy/b.md", "# OK\n```md\n[example](#missing)\n```\n`[sample](#missing)`"],
  ]);
  assert.deepEqual(checkCurrentGuides(guides, {}), []);
  guides.set("policy/b.md", "# Renamed");
  assert.deepEqual(checkCurrentGuides(guides, {}), [
    "operations/a.md: missing heading policy/b.md#ok",
  ]);
});

test("an isolated cycle cannot make guides reachable", () => {
  const guides = new Map([
    ["README.md", "# Docs"],
    ["a.md", "[b](b.md)"],
    ["b.md", "[a](a.md)"],
  ]);
  assert.deepEqual(checkCurrentGuides(guides, {}), [
    "a.md: unreachable from docs/README.md",
    "b.md: unreachable from docs/README.md",
  ]);
});

test("checks root npm commands but skips workspace scripts and JSON examples", () => {
  const commands = [
    "`npm run check:docs`",
    "npm run test --workspace=@ait/mobile",
    "npm run mobile -w app",
    '{"command":"npm run dev"}',
    "npm run gone",
    "`npm run typo`",
  ];
  assert.deepEqual(
    checkCurrentGuides(new Map([["README.md", commands.join("\n")]]), {
      "check:docs": "node check",
    }),
    ["README.md: unknown root npm script gone", "README.md: unknown root npm script typo"],
  );
});
