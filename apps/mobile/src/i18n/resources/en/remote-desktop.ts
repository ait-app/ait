export const remoteDesktop = {
  unattendedAccessSessionActive:
    "Disconnect the current remote desktop session, then enable unattended access on this computer.",
  unattendedAccess: "Allow unattended access",
  unattendedAccessHint:
    "Other desktops signed in to this Ait account can view and control this computer without approval for each connection. The operating system may still ask for screen or input permissions.",
  disabled: "Enable Experimental features in Settings → About to use remote desktop.",
  restricted: "Sign in to the same account in Ait Desktop on both computers.",
  declined: "The host declined the request.",
  timeout: "The host is unavailable or approval timed out.",
  busy: "The host is busy. Try again after the current session ends.",
  title: "Remote desktop",
  noDevices:
    "No other desktops are online. Open Ait Desktop on the other computer and sign in to this account.",
  open: "Open desktop",
  consent: "Host settings determine whether approval is needed.",
  desktopRequired: "Remote desktop requires Ait Desktop.",
  unavailable: "Desktop sharing is unavailable in this host session.",
  loading: "Checking desktop availability…",
  gathering: "Preparing the connection…",
  approval: "Waiting for the host. Request code {{code}}.",
  connecting: "Connecting to the screen…",
  connected: "Connected",
  disconnect: "Disconnect",
  watch: "View screen",
  control: "Request control",
  retry: "Retry",
  keys: "Click the screen to send keyboard input. Press Shift + Esc to release the keyboard.",
  lost: "The host connection ended.",
  network:
    "Could not connect to the desktop. Check the network on both computers and the online service’s TURN configuration.",
} as const;
