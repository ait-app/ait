import {
  filterAndRankModelRows,
  getAllProviderModelRows,
  getProviderModelRows,
  type ProviderSelectionModelRow,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";

export type ModelConnection = { id: string; name: string };

export type ModelBrowserView =
  | { kind: "all" }
  | { kind: "provider"; providerId: string; providerLabel: string; connection?: ModelConnection };

/** Older servers have no connection metadata, so their rows remain directly selectable. */
export function groupModelRows(rows: ProviderSelectionModelRow[], connection?: ModelConnection) {
  if (connection) {
    return {
      connections: [],
      rows: rows.flatMap((row) =>
        row.connection?.id === connection.id
          ? [{ ...row, modelLabel: row.connection.remoteModelId }]
          : [],
      ),
    };
  }
  if (!rows.some((row) => row.connection)) return { connections: [], rows };
  const groups = new Map<string, ModelConnection & { count: number }>();
  const direct = [];
  for (const row of rows) {
    if (!row.connection) {
      direct.push(row);
      continue;
    }
    const { id, name } = row.connection;
    const found = groups.get(id);
    if (found) found.count++;
    else groups.set(id, { id, name, count: 1 });
  }
  return { connections: [...groups.values()], rows: direct };
}

export function resolveModelBrowserScrolling({
  isNative,
  isCompact,
}: {
  isNative: boolean;
  isCompact: boolean;
}): "sheet" | "independent" {
  return isNative && isCompact ? "sheet" : "independent";
}

/** What the root view shows: the provider drill-down, or ranked cross-provider results. */
export type ModelBrowserAllView =
  | { kind: "browse" }
  | { kind: "searchResults"; rows: ProviderSelectionModelRow[] }
  | { kind: "noSearchMatches" };

export function resolveModelBrowserAllView({
  providers,
  normalizedQuery,
  isSearchFocused,
}: {
  providers: ProviderSelectorProvider[];
  normalizedQuery: string;
  isSearchFocused: boolean;
}): ModelBrowserAllView {
  if (!normalizedQuery && !isSearchFocused) {
    return { kind: "browse" };
  }
  const allRows = getAllProviderModelRows(providers);
  const rows = normalizedQuery ? filterAndRankModelRows(allRows, normalizedQuery) : allRows;
  if (rows.length === 0) {
    return { kind: "noSearchMatches" };
  }
  return { kind: "searchResults", rows };
}

/** Where the picker lands when it opens. A sole provider skips the redundant root view. */
export function resolveInitialModelBrowserView({
  providers,
  selectedProvider,
  selectedModel,
  hasProfiles,
}: {
  providers: ProviderSelectorProvider[];
  selectedProvider: string;
  selectedModel: string;
  hasProfiles: boolean;
}): ModelBrowserView {
  const singleProvider = providers.length === 1 ? providers[0] : undefined;
  if (singleProvider) {
    return {
      kind: "provider",
      providerId: singleProvider.id,
      providerLabel: singleProvider.label,
    };
  }

  if (hasProfiles) {
    return { kind: "all" };
  }

  if (selectedProvider.length > 0 && selectedModel.length > 0) {
    const provider = providers.find((entry) => entry.id === selectedProvider);
    if (provider?.modelSelection.kind === "models") {
      return { kind: "provider", providerId: provider.id, providerLabel: provider.label };
    }
  }

  return { kind: "all" };
}

const DESKTOP_MIN_HEIGHT = 220;
const DESKTOP_MAX_HEIGHT = 400;
// Rendered heights of the desktop browser's parts, from the styles in model-browser.tsx
// and the sheet header.
const DESKTOP_TITLE_HEIGHT = 32;
const DESKTOP_SEARCH_HEIGHT = 50;
const DESKTOP_HEADING_HEIGHT = 28;
const DESKTOP_ROW_HEIGHT = 36;
const DESKTOP_ROW_SEPARATOR_HEIGHT = 1;
/** The list pads its rows by 4 above and 32 below. */
const DESKTOP_LIST_PADDING = 36;

/**
 * Fixed height of the desktop popover's header and list, sized so the rows the current
 * view renders fit without scrolling until the cap. The root browse view lists providers
 * (plus the profiles section), not every model, so it must not grow with the total
 * model count. A footer under the list is not part of this height.
 */
export function resolveDesktopFixedHeight({
  view,
  providers,
  profileRows,
  isSearching,
}: {
  view: ModelBrowserView;
  providers: ProviderSelectorProvider[];
  /** Saved profile rows, or null when the picker has no profiles section. */
  profileRows: readonly { provider: string }[] | null;
  isSearching: boolean;
}): number {
  const header =
    view.kind === "provider" ? DESKTOP_TITLE_HEIGHT + DESKTOP_SEARCH_HEIGHT : DESKTOP_SEARCH_HEIGHT;
  const list = measureDesktopList({ view, providers, profileRows, isSearching });
  return Math.min(
    Math.max(DESKTOP_MIN_HEIGHT, header + DESKTOP_LIST_PADDING + list),
    DESKTOP_MAX_HEIGHT,
  );
}

function measureDesktopList({
  view,
  providers,
  profileRows,
  isSearching,
}: {
  view: ModelBrowserView;
  providers: ProviderSelectorProvider[];
  profileRows: readonly { provider: string }[] | null;
  isSearching: boolean;
}): number {
  if (view.kind === "provider") {
    const provider = providers.find((entry) => entry.id === view.providerId);
    const groups = groupModelRows(provider ? getProviderModelRows(provider) : [], view.connection);
    const modelRows = groups.rows.length + groups.connections.length;
    // The provider's own profiles sit under a heading above its models.
    const profileCount = profileRows?.filter((row) => row.provider === view.providerId).length ?? 0;
    const profiles =
      profileRows === null || view.connection || (groups.connections.length > 0 && !profileCount)
        ? 0
        : DESKTOP_HEADING_HEIGHT + profileCount * DESKTOP_ROW_HEIGHT;
    return profiles + modelRows * DESKTOP_ROW_HEIGHT;
  }
  // Keep the search frame stable while typing instead of resizing per keystroke.
  if (isSearching) {
    return getAllProviderModelRows(providers).length * DESKTOP_ROW_HEIGHT;
  }
  const providerRows =
    providers.length * DESKTOP_ROW_HEIGHT +
    Math.max(0, providers.length - 1) * DESKTOP_ROW_SEPARATOR_HEIGHT;
  if (profileRows === null) {
    return providerRows;
  }
  // The profiles heading and rows, then the "Providers" heading.
  return (
    DESKTOP_HEADING_HEIGHT +
    profileRows.length * DESKTOP_ROW_HEIGHT +
    DESKTOP_HEADING_HEIGHT +
    providerRows
  );
}
