export const agentPanel = {
  quotaResume: {
    paused: "Task paused at subscription limit",
    title: "{{provider}} subscription limit reached",
    reset: "Resets at {{time}} · {{remaining}} left",
    unknown: "No reset time was reported. Choose when to resume.",
    description:
      "Automatic continuation starts 2 minutes after the estimated reset. A custom time is used as entered. You can close the app if the host and AIT service stay online. Continuing manually cancels the schedule.",
    name: "Schedule continuation",
    prompt:
      "Continue the unfinished task from where you stopped. Check progress first to avoid repeating completed actions.",
    confirm: "Resume automatically",
    custom: "Choose another time",
    scheduled: "Continuation scheduled",
    waiting: "Resuming at {{time}} · {{remaining}} left",
    cancel: "Cancel continuation",
  },
  states: {
    notFound: "Agent not found",
    failedToLoad: "Failed to load agent",
    reconnecting: "Reconnecting to host",
    updating: "Updating messages",
    timelineSyncFailed: "Couldn't refresh agent history.",
    timelineSyncRetrying: "Retrying…",
    archivingTitle: "Archiving agent...",
    archivingSubtitle: "Please wait while we archive this agent.",
  },
  unavailable: {
    selectedHost: "Selected host",
    unknownHost: "Cannot open this agent because {{serverLabel}} is not configured on this device.",
    addHost: "Add the host in Settings or open an agent on a configured server to continue.",
    preparingSession: "Preparing {{serverLabel}} session...",
    connecting: "Connecting to {{serverLabel}}...",
    showSoon: "We will show this agent in a moment.",
    showWhenOnline: "We will show this agent once the host is online.",
    reconnectingTo: "Reconnecting to {{serverLabel}}...",
    showAgainWhenReachable: "We will show this agent again as soon as the host is reachable.",
  },
  archived: {
    callout: "This agent is archived",
    unarchive: "Unarchive",
  },
};
