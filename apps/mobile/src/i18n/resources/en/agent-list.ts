export const agentList = {
  pageDescription: "Sessions from all your hosts, most recent first.",
  columns: {
    session: "Session",
    project: "Project",
    host: "Host",
    branch: "Branch",
    lastActive: "Last active",
  },
  fallbackTitle: "New session",
  dateSections: {
    today: "Today",
    yesterday: "Yesterday",
    thisWeek: "This week",
    thisMonth: "This month",
    older: "Older",
  },
  badges: {
    archived: "Archived",
    pending: "{{count}} pending",
  },
  archiveSheet: {
    hostOffline: "Host offline",
    runningAgent: "This agent is still running. Archiving it will stop the agent.",
    archive: "Archive",
  },
};
