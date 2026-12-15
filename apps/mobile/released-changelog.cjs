// The app bundles CHANGELOG.md for an instant, offline first paint and fetches the live copy from
// main whenever the changelog opens. Most commits only add to "## Unreleased", and the bundled
// text is part of Metro's cache key (metro.config.cjs), so bundling only released notes keeps
// that cache valid between releases. A release renames the section, so shipped builds lose nothing.
const UNRELEASED = /^ {0,3}##[ \t]+unreleased[ \t]*$/i;
const RELEASE = /^ {0,3}##(?:[ \t]|$)/;
const FENCE = /^\s*(`{3,}|~{3,})/;

function releasedChangelog(markdown) {
  const kept = [];
  let skipping = false;
  let fence = null;
  for (const line of markdown.split("\n")) {
    const opener = FENCE.exec(line)?.[1];
    if (fence) {
      if (opener && opener[0] === fence[0] && opener.length >= fence.length) fence = null;
    } else if (opener) {
      fence = opener;
    } else if (RELEASE.test(line)) {
      skipping = UNRELEASED.test(line);
    }
    if (!skipping) kept.push(line);
  }
  return kept.join("\n");
}

module.exports = { releasedChangelog };
