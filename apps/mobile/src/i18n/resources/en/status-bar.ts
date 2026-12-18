export const statusBar = {
  label: "Status bar",
  menu: {
    groups: {
      host: "Host",
      workspace: "Current workspace",
      session: "Current session",
      global: "Global",
    },
    items: {
      host: "Host",
      cpu: "CPU",
      branch: "Branch",
      sync: "Ahead and behind",
      diff: "Changed lines",
      pr: "Pull request",
      sessionCost: "Session cost",
      tasks: "Tasks",
      appVersion: "App version",
    },
  },
  host: {
    connected: "{{host}} · Connected",
    uptime: "up {{hours}} h",
    offlineDetail: "Ait reconnects on its own; tasks on the host keep running",
    reconnect: "Reconnect",
    action: "Click to view host status",
  },
  cpu: {
    headline: "CPU usage {{value}}",
    high: "At or above 90%",
  },
  memory: {
    headline: "Memory used {{value}}",
    pressureHeadline: "Memory pressure {{value}}",
  },
  disk: {
    headline: "System disk used {{value}}",
  },
  branch: {
    headline: "Branch {{name}}",
  },
  sync: {
    headline: "{{ahead}} ahead of remote, {{behind}} behind",
  },
  diff: {
    lines: "{{added}} added, {{removed}} removed",
  },
  changesAction: "Click to view changes",
  pr: {
    passed_one: "{{count}} check passed",
    passed_other: "All {{count}} checks passed",
    failed_one: "{{count}} check failed: {{names}}",
    failed_other: "{{count}} checks failed: {{names}}",
    failedUnnamed: "Checks failed",
    passedAlongside: "{{passed}} passed",
    pending_one: "{{count}} check pending",
    pending_other: "{{count}} checks pending",
    pendingUnnamed: "Checks pending",
    action: "Click to open the pull request",
    action_mr: "Click to open the merge request",
  },
  context: {
    high: "Filling up",
    critical: "Nearly full; older context will be compacted",
  },
  tasks: {
    running_one: "{{count}} task running",
    running_other: "{{count}} tasks running",
    failed_one: "{{count}} task failed",
    failed_other: "{{count}} tasks failed",
    idle: "No tasks running",
    idleDetail: "All agents are idle",
    action: "Click to open Tasks",
  },
  usage: {
    headline: "{{source}} plan usage",
    action: "Click to open usage settings",
  },
  appVersion: {
    headline: "App version {{version}}",
  },
};
