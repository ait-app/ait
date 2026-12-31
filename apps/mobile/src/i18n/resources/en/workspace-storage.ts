export const workspaceStorage = {
  title: "Workspace storage",
  description: "Disk space used by the folder of each workspace on this host.",
  calculate: "Calculate",
  recalculate: "Recalculate",
  calculating: "Calculating…",
  empty:
    "Nothing has been measured yet. Calculating reads every workspace folder and can take a few minutes when there are many large ones.",
  noWorkspaces: "This host has no workspaces to measure.",
  offline: "Connect to this host to see workspace storage",
  upgrade: "Update this host to see workspace storage.",
  restricted: "Workspace storage is shown only to people who have access to the whole host.",
  loading: "Reading the last calculation…",
  progress: "Measuring… {{done}} of {{total}}",
  summary: "{{size}} in total · calculated {{time}}",
  summaryAtLeast: "More than {{size}} in total · calculated {{time}}",
  total: "{{size}} in total",
  totalAtLeast: "More than {{size}} in total",
  notListed: "Workspaces added since this calculation: {{added}}. Recalculate to include them.",
  selectAll: "Select all",
  selectWorkspace: "Select {{name}}",
  archive: "Archive",
  archiveWorkspace: "Archive {{name}}",
  archiveSelected: "Archive selected ({{selected}})",
  archivingSelected: "Archiving {{done}} of {{total}}…",
  frees: "Frees {{size}}",
  freesAtLeast: "Frees more than {{size}}",
  freesUnknown: "Frees space that has not been measured",
  measuring: "Measuring…",
  atLeast: "More than {{size}}",
  keepsFiles: "Archiving keeps these files on disk",
  insideFolder: "In {{folder}}, which is deleted when the last workspace in it is archived",
  freesNothing: "No disk space is freed: archiving deletes no files.",
  commitsStay: "Commits on a branch stay in the worktree's repository.",
  missing: "Folder not found",
  failed: "Folder could not be read",
  single: {
    closes: "Its agents and terminals are closed.",
    frees: "Archiving deletes {{folder}} and frees {{size}}.",
    freesAtLeast: "Archiving deletes {{folder}} and frees more than {{size}}.",
    freesUnknown: "Archiving deletes {{folder}}. Its size has not been measured.",
    missing:
      "{{folder}} was not found when it was measured. If it is there again, archiving deletes it.",
    held: "{{folder}} stays on disk while other workspaces are in it: {{names}}. Without them, archiving deletes it.",
    wholeFolder:
      "This is the last workspace in that folder, so everything in it is deleted. That includes every worktree with its uncommitted changes, and any repository cloned there with all its commits.",
    unsaved: "This workspace has uncommitted changes. They are deleted with the folder.",
    repository:
      "This workspace is a repository of its own, not a worktree. It is deleted with all its commits, including any that were never pushed.",
  },
  bulk: {
    title: "Archive the selected workspaces?",
    closes: "Workspaces selected: {{selected}}. Their agents and terminals are closed.",
    frees: "{{size}} is freed by deleting the folders Ait created for these workspaces.",
    freesAtLeast:
      "More than {{size}} is freed by deleting the folders Ait created for these workspaces.",
    freesUnknown:
      "The folders Ait created for these workspaces are deleted. Their size has not been measured.",
    missing:
      "These folders were not found when they were measured. Any that are there again are deleted: {{names}}",
    held: "These folders stay on disk while other workspaces are in them. Without those, archiving deletes them: {{names}}",
    unsaved:
      "These workspaces have uncommitted changes, which are deleted with their folders: {{names}}",
    isolated:
      "These are isolated copies of folders. Changes that were not applied to the original folders are lost: {{names}}",
    folders:
      "These folders are deleted with everything in them, which includes every worktree with its uncommitted changes and any repository cloned there with all its commits: {{names}}",
    repositories:
      "These are repositories of their own, not worktrees. They are deleted with all their commits, including any that were never pushed: {{names}}",
    failed: "Could not archive: {{names}}",
  },
  shared: {
    title: "Shared workspace storage",
    subtitle: "{{workspaces}} workspace using deduplicated storage",
    subtitlePlural: "{{workspaces}} workspaces using deduplicated storage",
    logicalTotal: "Logical total",
    physicalUsage: "Actual disk usage",
    dedupSaved: "Deduplication savings",
    dedupSavedWithPercent: "{{size}} ({{percent}}%)",
    reclaimable: "Reclaimable space",
    needsCompactHint: "Compaction is recommended to reclaim freed storage space.",
    compact: "Compact & reclaim space",
    compacting: "Compacting…",
    doctor: "Health check",
    checking: "Checking…",
    sharedHint:
      "Shares deduplicated storage — archiving one workspace does not immediately free its full size; compact above to reclaim space",
    compactFreed: "Compaction complete: freed {{freed}} ({{before}} → {{after}}).",
    compactAlreadyCompact: "Compaction complete: storage is already compact ({{after}}).",
    compactBusy:
      "Skipped {{busy}} busy workspace(s); close active sessions or terminals and try again.",
    compactFreedWithBusy:
      "Freed {{freed}} ({{before}} → {{after}}), skipped {{busy}} busy workspace(s).",
    doctorAllOk: "Health check passed.",
    doctorIssues: "Health check found issues: {{details}}",
    doctorIssuesUnspecified: "Health check found issues. See the host's log for details.",
  },
};
