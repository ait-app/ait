import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DECISIONS_DIRECTORY, checkDecisions, indexIntroduction, readDecisions } from "./adr.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const excludedDirectories = new Set([
  "node_modules",
  "Pods",
  "dist",
  "build",
  "release",
  "release-resources",
  "test-results",
]);

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || excludedDirectories.has(entry.name)) return [];
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return markdownFiles(file);
    return entry.isFile() && entry.name.endsWith(".md") ? [file] : [];
  });
}

/** `read` lets the caller withhold text whose links it does not want checked. */
export function checkDocumentationLinks(files, read = (file) => readFileSync(file, "utf8")) {
  const problems = [];
  for (const file of files) {
    const markdown = read(file).replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
    for (const match of markdown.matchAll(/\[[^\]]*\]\((<[^>]*>|[^\s)]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1].replace(/^<|>$/g, "");
      if (/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(target)) continue;
      const localPath = decodeURIComponent(target.split(/[?#]/, 1)[0]);
      if (!localPath || existsSync(path.resolve(path.dirname(file), localPath))) continue;
      problems.push(`${file}: missing local link ${target}`);
    }
  }
  return problems;
}

/**
 * docs/policy/documentation.md: `docs/README.md` navigates by task and leaves ADRs to the generated
 * index, and per-PR evidence goes in the PR description rather than `docs/reports/`.
 */
export function checkDocumentationLayout({ navigation, reports }) {
  const problems = [];
  for (const match of navigation.matchAll(/\]\((decisions\/[^/)\s]+\/adr-[^)\s]+)\)/g)) {
    problems.push(
      `docs/README.md: links ADR ${match[1]}; link the spec or operations page, or decisions/README.md`,
    );
  }
  for (const entry of reports.filter((name) => name !== "README.md").toSorted()) {
    problems.push(`docs/reports/${entry}: put verification evidence in the PR description`);
  }
  return problems;
}

function headingIds(markdown) {
  const ids = new Set();
  for (const [, title] of markdown.matchAll(/^ {0,3}#{1,6}[ \t]+(.+)$/gm)) {
    const base = title
      .trim()
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    let id = base;
    for (let suffix = 1; ids.has(id); suffix++) id = base + "-" + suffix;
    ids.add(id);
  }
  return ids;
}

// Paths relative to docs/. Archived examples and historical decisions have their own context.
export function checkCurrentGuides(guides, scripts) {
  const problems = [];
  const links = new Map();
  const headings = new Map();
  for (const [file, source] of guides) {
    const markdown = source.replace(/^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^(?:`{3,}|~{3,})\s*$/gm, "\n");
    headings.set(file, headingIds(markdown));
    const outgoing = [];
    for (const [, target] of markdown
      .replace(/`[^`\n]+`/g, "")
      .matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
      const [pathname, fragment] = target.split("#");
      const dest = pathname
        ? path.posix.join(path.posix.dirname(file), decodeURIComponent(pathname))
        : file;
      if (guides.has(dest)) outgoing.push({ dest, fragment });
    }
    links.set(file, outgoing);
    for (const [, name, args] of source.matchAll(/(?:^|`)npm run ([\w:.-]+)([^`\n]*)/gm)) {
      if (!/(?:^|\s)(?:-w|--workspace)(?:=|\s|$)/.test(args) && !Object.hasOwn(scripts, name)) {
        problems.push(file + ": unknown root npm script " + name);
      }
    }
  }
  const reachable = new Set(["README.md"]);
  for (const file of reachable) {
    for (const { dest, fragment } of links.get(file) ?? []) {
      reachable.add(dest);
      if (fragment && !headings.get(dest).has(decodeURIComponent(fragment))) {
        problems.push(file + ": missing heading " + dest + "#" + fragment);
      }
    }
  }
  for (const file of guides.keys()) {
    if (!reachable.has(file)) problems.push(file + ": unreachable from docs/README.md");
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const files = [
    path.join(repository, "README.md"),
    path.join(repository, "AGENTS.md"),
    ...["docs", "apps", "packages", "crates", "bins", "assets/brand", "paseo"].flatMap(
      (directory) => markdownFiles(path.join(repository, directory)),
    ),
  ];
  const decisions = readDecisions(repository);
  // The index sections are regenerated on main after a merge, so until then they may still link
  // an ADR that the change renamed or removed.
  const index = path.join(repository, DECISIONS_DIRECTORY, "README.md");
  const guides = new Map();
  for (const file of files) {
    const name = path.relative(path.join(repository, "docs"), file).split(path.sep).join("/");
    if (name === "README.md" || /^(architecture|operations|plans|policy)\//.test(name)) {
      guides.set(name, readFileSync(file, "utf8"));
    }
  }
  const problems = [
    ...checkCurrentGuides(
      guides,
      JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8")).scripts,
    ),
    ...checkDocumentationLinks(files, (file) => {
      const text = readFileSync(file, "utf8");
      return file === index ? indexIntroduction(text) : text;
    }),
    ...checkDocumentationLayout({
      navigation: readFileSync(path.join(repository, "docs", "README.md"), "utf8"),
      reports: readdirSync(path.join(repository, "docs", "reports")),
    }),
    ...checkDecisions(decisions, {
      exists: (owned) => existsSync(path.join(repository, owned)),
    }),
  ];
  if (problems.length) {
    console.error(problems.map((problem) => problem.replaceAll(repository, "")).join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Verified local links in ${files.length} Markdown documents and metadata of ${decisions.length} ADRs.`,
    );
  }
}
