import type { McpServerConfig, McpTransport } from "@ait/protocol/messages";

export const MCP_TRANSPORTS: readonly McpTransport[] = ["stdio", "http", "sse"];

/** How a connection kind is written everywhere on the page. */
export function transportLabel(type: McpTransport): string {
  return type === "stdio" ? type : type.toUpperCase();
}

export interface ValueRow {
  id: number;
  key: string;
  value: string;
  /** The key whose stored value a blank `value` keeps; null for a row typed here. */
  savedKey: string | null;
}

export interface McpDraft {
  type: McpTransport;
  command: string;
  args: string;
  /** Loaded arguments, sent back as they were unless edited: one may be empty or span lines. */
  savedArgs: readonly string[];
  cwd: string;
  url: string;
  /** The loaded address, which may hold placeholders only the CLI understands. */
  savedUrl: string;
  env: ValueRow[];
  headers: ValueRow[];
}

export const emptyDraft: McpDraft = {
  type: "stdio",
  command: "",
  args: "",
  savedArgs: [],
  cwd: "",
  url: "",
  savedUrl: "",
  env: [],
  headers: [],
};

function rows(values: Record<string, string | null> | undefined): ValueRow[] {
  return Object.entries(values ?? {}).map(([key, value], index) => ({
    // Negative, so rows added later never collide with loaded ones.
    id: -1 - index,
    key,
    value: value ?? "",
    savedKey: value === null ? key : null,
  }));
}

export function draftFromConfig(config: McpServerConfig): McpDraft {
  if (config.type === "stdio") {
    return {
      ...emptyDraft,
      command: config.command,
      args: config.args?.join("\n") ?? "",
      savedArgs: config.args ?? [],
      cwd: config.cwd ?? "",
      env: rows(config.env),
    };
  }
  return {
    ...emptyDraft,
    type: config.type,
    url: config.url,
    savedUrl: config.url,
    headers: rows(config.headers),
  };
}

export function isSavedRow(row: ValueRow): boolean {
  return row.savedKey !== null && row.savedKey === row.key;
}

export function activeRows(draft: McpDraft): ValueRow[] {
  return draft.type === "stdio" ? draft.env : draft.headers;
}

export type NameError = "invalid" | "reserved" | "taken";

export function nameError(name: string, taken: readonly string[]): NameError | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) return "invalid";
  if (name === "ait") return "reserved";
  return taken.includes(name) ? "taken" : null;
}

export function hasValidUrl({ url, savedUrl }: McpDraft): boolean {
  return (savedUrl !== "" && url === savedUrl) || /^https?:\/\/\S+$/.test(url.trim());
}

export function hasInvalidRows(draft: McpDraft): boolean {
  const entries = activeRows(draft);
  // Header names are case-insensitive, environment variables are not.
  const keys = entries.map((row) =>
    draft.type === "stdio" ? row.key.trim() : row.key.trim().toLowerCase(),
  );
  return (
    new Set(keys).size !== keys.length ||
    entries.some((row) => !row.key.trim() || (!row.value && !isSavedRow(row)))
  );
}

export function isCompleteDraft(draft: McpDraft): boolean {
  const target = draft.type === "stdio" ? draft.command.trim() !== "" : hasValidUrl(draft);
  return target && !hasInvalidRows(draft);
}

export function draftToConfig(draft: McpDraft): McpServerConfig {
  const entries = activeRows(draft);
  const values = entries.length
    ? Object.fromEntries(
        entries.map((row) => [
          row.key.trim(),
          row.value === "" && isSavedRow(row) ? null : row.value,
        ]),
      )
    : undefined;
  if (draft.type === "stdio") {
    const args =
      draft.args === draft.savedArgs.join("\n")
        ? [...draft.savedArgs]
        : draft.args.split(/\r?\n/).filter(Boolean);
    const cwd = draft.cwd.trim();
    return {
      type: "stdio",
      command: draft.command.trim(),
      ...(args.length ? { args } : {}),
      ...(cwd ? { cwd } : {}),
      ...(values ? { env: values } : {}),
    };
  }
  return {
    type: draft.type,
    url: draft.url === draft.savedUrl ? draft.url : draft.url.trim(),
    ...(values ? { headers: values } : {}),
  };
}
