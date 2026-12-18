const BUILTIN_SIDEBAR_NAV_IDS = [
  "new-project",
  "tasks",
  "history",
  "search",
  "shared",
  "schedules",
  "bots",
] as const;
export type BuiltinSidebarNavId = (typeof BUILTIN_SIDEBAR_NAV_IDS)[number];

/** Persisted shape. Array order is the display order. */
export interface SidebarNavPreference {
  key: string;
  visible: boolean;
}

export interface BuiltinSidebarNavItem {
  kind: "builtin";
  key: BuiltinSidebarNavId;
  id: BuiltinSidebarNavId;
  visible: boolean;
}

export type SidebarNavItem = BuiltinSidebarNavItem;

const BUILTIN_LABEL_KEYS: Record<BuiltinSidebarNavId, string> = {
  "new-project": "sidebar.actions.newProject",
  tasks: "taskBoard.title",
  history: "sidebar.sections.sessions",
  search: "sidebar.sections.search",
  shared: "sharing.title",
  schedules: "sidebar.sections.schedules",
  bots: "sidebar.sections.bots",
};

export function builtinSidebarNavLabelKey(id: BuiltinSidebarNavId): string {
  return BUILTIN_LABEL_KEYS[id];
}

/**
 * Shortcut action ids (`resolveShortcutKeysForAction`) for the builtins that have one.
 * Both the sidebar row and the Appearance settings row read the badge from here so the
 * two never disagree about which shortcut belongs to which item.
 */
const BUILTIN_SHORTCUT_ACTIONS: Record<BuiltinSidebarNavId, string | null> = {
  // The add-project binding kept the id "new-agent" so existing overrides still apply.
  "new-project": "new-agent",
  tasks: null,
  history: null,
  search: "toggle-command-center",
  shared: null,
  schedules: null,
  bots: null,
};

export function builtinSidebarNavShortcutAction(id: BuiltinSidebarNavId): string | null {
  return BUILTIN_SHORTCUT_ACTIONS[id];
}

function isBuiltinSidebarNavId(key: string): key is BuiltinSidebarNavId {
  return (BUILTIN_SIDEBAR_NAV_IDS as readonly string[]).includes(key);
}

/**
 * The top button created a workspace until it became New project: a workspace is created from
 * its project's row, so one button no longer does the same job at two levels of the tree. A saved
 * position and visibility carry over to the button that took its place.
 */
const RENAMED_SIDEBAR_NAV_KEYS: Readonly<Record<string, BuiltinSidebarNavId>> = {
  "new-workspace": "new-project",
};

function currentSidebarNavKey(key: string): string {
  return RENAMED_SIDEBAR_NAV_KEYS[key] ?? key;
}

/**
 * Items a user must opt into. History repeats the recent sessions listed under the composer,
 * which link to the full history, so it no longer takes a row by default.
 */
const HIDDEN_BY_DEFAULT_SIDEBAR_NAV_IDS: ReadonlySet<BuiltinSidebarNavId> = new Set(["history"]);

/** Items offered only while the client's experimental features are on. */
const EXPERIMENTAL_SIDEBAR_NAV_IDS: ReadonlySet<BuiltinSidebarNavId> = new Set(["bots"]);

/**
 * The items on offer, in display order. An experimental item is left out while
 * `experimentalFeatures` is off; its saved preference stays stored, so it returns
 * where the user left it.
 */
export function resolveSidebarNavItems(input: {
  preferences: readonly SidebarNavPreference[];
  experimentalFeatures?: boolean;
}): SidebarNavItem[] {
  const items: SidebarNavItem[] = [];
  const placed = new Set<string>();
  const offered = (id: BuiltinSidebarNavId) =>
    input.experimentalFeatures === true || !EXPERIMENTAL_SIDEBAR_NAV_IDS.has(id);

  for (const preference of input.preferences) {
    const key = currentSidebarNavKey(preference.key);
    if (placed.has(key)) continue;
    if (isBuiltinSidebarNavId(key) && offered(key)) {
      placed.add(key);
      items.push({ kind: "builtin", key, id: key, visible: preference.visible });
    }
  }

  for (const id of BUILTIN_SIDEBAR_NAV_IDS) {
    if (placed.has(id) || !offered(id)) continue;
    items.push({
      kind: "builtin",
      key: id,
      id,
      visible: !HIDDEN_BY_DEFAULT_SIDEBAR_NAV_IDS.has(id),
    });
  }
  return items;
}

/**
 * Persist only supported built-in items; discard removed extension preferences.
 */
function toPreferences(
  items: readonly SidebarNavItem[],
  previous: readonly SidebarNavPreference[],
): SidebarNavPreference[] {
  const remaining = items.map(({ key, visible }) => ({ key, visible }));
  const availableKeys = new Set<string>(remaining.map((preference) => preference.key));
  const preferences: SidebarNavPreference[] = [];
  const seenPrevious = new Set<string>();

  for (const preference of previous) {
    const key = currentSidebarNavKey(preference.key);
    if (seenPrevious.has(key)) continue;
    seenPrevious.add(key);

    if (availableKeys.has(key)) {
      const next = remaining.shift();
      if (next) preferences.push(next);
      continue;
    }

    if (isBuiltinSidebarNavId(key)) {
      preferences.push({ key, visible: preference.visible });
    }
  }

  preferences.push(...remaining);
  return preferences;
}

export function setSidebarNavItemVisible(input: {
  items: readonly SidebarNavItem[];
  key: string;
  visible: boolean;
  previous: readonly SidebarNavPreference[];
}): SidebarNavPreference[] {
  const items = input.items.map((item) =>
    item.key === input.key ? { ...item, visible: input.visible } : item,
  );
  return toPreferences(items, input.previous);
}

export function moveSidebarNavItem(input: {
  items: readonly SidebarNavItem[];
  key: string;
  direction: "up" | "down";
  previous: readonly SidebarNavPreference[];
}): SidebarNavPreference[] {
  const from = input.items.findIndex((item) => item.key === input.key);
  const to = input.direction === "up" ? from - 1 : from + 1;
  const canMove = from !== -1 && to >= 0 && to < input.items.length;
  if (!canMove) {
    return toPreferences(input.items, input.previous);
  }
  const items = [...input.items];
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved);
  return toPreferences(items, input.previous);
}
