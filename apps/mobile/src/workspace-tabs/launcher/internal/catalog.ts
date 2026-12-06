const PRIMARY_LAUNCH_ORDER = [
  "agent",
  "bot",
  "workspaceManager",
  "notebook",
  "terminal",
  "changes",
  "diff",
  "files",
  "browser",
  "pullRequest",
  "schedule",
] as const;

const SUPPORTING_LAUNCH_ORDER = [
  "changes",
  "terminal",
  "diff",
  "files",
  "agent",
  "bot",
  "workspaceManager",
  "notebook",
  "browser",
  "pullRequest",
  "schedule",
] as const;

export type BuiltInLaunchItemId = (typeof PRIMARY_LAUNCH_ORDER)[number];

export function getBuiltInLaunchOrder(purpose: "primary" | "supporting") {
  return purpose === "supporting" ? SUPPORTING_LAUNCH_ORDER : PRIMARY_LAUNCH_ORDER;
}
