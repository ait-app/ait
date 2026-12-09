import { normalizeBrowserUrl } from "./store/state";

export const SEARCH_ENGINES = ["Bing", "Google", "Baidu"] as const;
export type SearchEngine = (typeof SEARCH_ENGINES)[number];

const SEARCH_URLS: Record<SearchEngine, readonly [string, string]> = {
  Bing: ["https://www.bing.com/search", "q"],
  Google: ["https://www.google.com/search", "q"],
  Baidu: ["https://www.baidu.com/s", "wd"],
};

// Schemes still treated as addresses when followed by free text (`javascript: alert(1)`).
const KNOWN_SCHEMES = new Set(
  "http https file javascript data about blob view-source chrome ftp ws wss mailto".split(" "),
);
// Source-file extensions that look like TLDs but are almost never meant as sites.
const FILE_EXTENSIONS = new Set(
  "js ts jsx tsx mjs cjs json php java kt cpp hpp css scss html vue svelte yaml yml toml lock txt log go rb".split(
    " ",
  ),
);
const SCHEME = /^([a-z][a-z\d+.-]*):/i;
// Optional `host[:port]` followed by a path, query, hash or the end.
const DOTTED_HOST = /^((?:[^\s./?#:@]+\.)+([^\s./?#:@]+))(?::\d+)?(?:[/?#]|$)/;
const LOCAL_HOST = /^(?:localhost|\[[\da-f:.]+\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]|$)/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const TLD = /^(?:\p{L}{2,}|xn--[a-z\d-]+)$/iu;

function looksLikeHost(input: string): boolean {
  if (LOCAL_HOST.test(input)) return true;
  const match = DOTTED_HOST.exec(input);
  if (!match) return false;
  const tld = match[2]!.toLowerCase();
  return IPV4.test(match[1]!) || (TLD.test(tld) && !FILE_EXTENSIONS.has(tld));
}

/** Resolve only human address-bar submissions, never stored URLs or agent navigation. */
export function resolveAddressInput(value: string, engine: SearchEngine): string | null {
  const input = value.trim();
  if (!input) return null;
  // Local paths never reach a search engine; the pane reports `file:` as unsupported.
  if (/^(?:\/(?!\/)|~\/|\.{1,2}\/|[a-z]:[\\/])/i.test(input)) {
    return `file://${input.startsWith("/") ? "" : "/"}${input}`;
  }
  const hasSpace = /\s/.test(input);
  const scheme = SCHEME.exec(input)?.[1]?.toLowerCase();
  // Explicit addresses stay on the navigation path (including blocked protocols), so an
  // invalid or private URL is never retried as a search.
  if (
    scheme
      ? !hasSpace || KNOWN_SCHEMES.has(scheme)
      : !hasSpace && (input.startsWith("//") || looksLikeHost(input))
  ) {
    return normalizeBrowserUrl(input);
  }
  const [endpoint, key] = SEARCH_URLS[engine];
  const url = new URL(endpoint);
  url.searchParams.set(key, input);
  return url.href;
}
