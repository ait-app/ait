/**
 * Which items the desktop status bar shows. Each is independent: turning one off removes it from
 * the bar and gives its space back. The host item is always on, since every host metric and the
 * host details hang off it.
 *
 * Pure on purpose, so `hooks/use-settings/storage.ts` can import it.
 */

export const STATUS_BAR_ITEMS = [
  "host",
  "cpu",
  "memory",
  "disk",
  "network",
  "branch",
  "sync",
  "diff",
  "pr",
  "context",
  "sessionCost",
  "generationSpeed",
  "tasks",
  "usage",
  "appVersion",
] as const;

export type StatusBarItem = (typeof STATUS_BAR_ITEMS)[number];

export type StatusBarItems = Record<StatusBarItem, boolean>;

/** The visibility toggle and the way pinned usage is drawn are independent. */
export const STATUS_BAR_USAGE_MODES = ["auto", "percent", "meter", "both"] as const;
export type StatusBarUsageMode = (typeof STATUS_BAR_USAGE_MODES)[number];

/** The persisted record is merged over these explicit product defaults. */
export const DEFAULT_STATUS_BAR_ITEMS: StatusBarItems = {
  host: true,
  cpu: true,
  memory: true,
  disk: true,
  network: false,
  branch: true,
  sync: true,
  diff: true,
  pr: true,
  context: true,
  sessionCost: false,
  generationSpeed: false,
  tasks: true,
  usage: true,
  appVersion: false,
};

export type StatusBarItemGroup = "host" | "workspace" | "session" | "global";

/** The right-click menu's sections, in bar order. */
export const STATUS_BAR_ITEM_GROUPS: readonly {
  group: StatusBarItemGroup;
  items: readonly StatusBarItem[];
}[] = [
  { group: "host", items: ["host", "cpu", "memory", "disk", "network"] },
  { group: "workspace", items: ["branch", "sync", "diff", "pr"] },
  { group: "session", items: ["context", "sessionCost", "generationSpeed"] },
  { group: "global", items: ["tasks", "usage", "appVersion"] },
];

/** Whether an item may draw. The host item ignores a stored `false`. */
export function isStatusBarItemShown(items: StatusBarItems, item: StatusBarItem): boolean {
  return item === "host" || items[item];
}
