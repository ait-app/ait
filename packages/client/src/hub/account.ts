import type { HubLinkState } from "./link.js";

/** Public state contains no tickets, resume tokens or node credentials. */
export interface HubAccountSnapshot {
  state: HubLinkState;
  linkId: string | null;
  centerUrl: string | null;
  methods: readonly string[];
  /**
   * The signed-in account's ID at the center, the one shares, group members and message senders
   * carry. It is not the access token's `sub`. Null until a center that names it welcomes the
   * link; optional for older desktop main processes.
   */
  userId?: string | null;
  /** Present after `share.subscribe`; optional for older desktop main processes. */
  groups?: readonly HubGroup[] | null;
  /** Resources other accounts share with this account. */
  shares?: readonly HubShare[] | null;
}

/** Account event identity is independent of the transport sequence and resource ID. */
export interface HubAccountEvent {
  subscriptionId: string;
  cursor: number;
  hostId: string;
  eventId: string;
  resourceId?: string | null;
  method: string;
  params: unknown;
  /** Desktop's shared link can suppress alerts for a resource focused in another window. */
  notificationSuppressed?: boolean;
}

/** Account services can live in the current process or behind the desktop IPC boundary. */
export interface HubAccountConnection {
  snapshot(): HubAccountSnapshot;
  subscribe(listener: () => void): () => void;
  /** Subscribe to group and share snapshots when this connection supports resource sharing. */
  subscribeShares?(): () => void;
  call<T = unknown>(method: string, params: unknown): Promise<T>;
  /** Report visibility and focus; the link sends them in `state` frames. */
  reportPresence(presence: HubPresence): Promise<void>;
  onEvent(listener: (event: HubAccountEvent) => void): () => void;
}

/** Visibility and focus of this endpoint. */
export interface HubPresence {
  appVisible: boolean;
  deviceType: string;
  focusedHostId?: string;
  focusedAgentId?: string | null;
  focusedTerminalId?: string | null;
}

/** Only access-side services may be invoked by a renderer. */
export const HUB_ACCESS_METHODS = [
  "push.register",
  "push.unregister.request",
  "session.events.set_subscription.request",
  "server.status.subscribe",
  "creation.subscribe.request",
  "agent.timeline.set_subscription.request",
  "subscription.release.request",
  "project.list.request",
  "workspace.list.request",
  "agent.list.request",
  "hub.events.get_cursor",
  "share.subscribe",
  "group.members.list",
  "share.revoke",
] as const;

/** One group of the account, as pushed in `groups` snapshots after `share.subscribe`. */
export interface HubGroup {
  groupId: string;
  name: string;
  slug: string;
  status: string;
  myRole: string;
  /** Changes whenever membership changes; reload `group.members.list` when it does. */
  memberVersion: number;
}

/** Kind of resource a share grants: one workspace, one project, or the whole node (Host). */
export type HubShareResourceKind = "workspace" | "project" | "node";

/** A resource another account shares with this one, from `share_presence` snapshots. */
export interface HubShare {
  shareId: string;
  /** Both group fields are null for a direct share. */
  groupId: string | null;
  groupName: string | null;
  hostId: string;
  /** Serve endpoint to open the guest session to, together with `shareId`. */
  nodeId: string;
  hostName: string;
  /**
   * The sharing account. `displayName` and `username` may be null: accounts need not set a
   * display name or choose a handle, and older centers send no `username`.
   */
  owner: { userId: string; displayName: string | null; username?: string | null };
  resourceKind: HubShareResourceKind;
  /** Workspace ID, project ID, or `""` for a node share. */
  resourceKey: string;
  displayName: string;
  projectName: string | null;
  permission: string;
  state: "online" | "reconnecting";
}

/**
 * One member of a group, as returned by `group.members.list`. Contact details are present
 * only for group administrators; other members see `contactHint`, a contact with most
 * characters hidden, to tell members apart.
 */
export interface HubGroupMember {
  userId: string;
  displayName: string | null;
  /** Unique account handle; null until the account chooses one, absent from older centers. */
  username?: string | null;
  /** Masked email or phone number, e.g. `b***@example.com`; absent from older centers. */
  contactHint?: string;
  /** Only for group administrators. */
  email?: string | null;
  /** Only for group administrators. */
  phoneNumber?: string | null;
  role: string;
  joinedAt: string;
}

/** Result of `group.members.list`. */
export interface HubGroupMembers {
  memberVersion: number;
  members: HubGroupMember[];
}

export interface HubDirectoryItem {
  hostId: string;
  id: string;
  data: Record<string, unknown>;
  revision: number;
  updatedAt: string;
  online: boolean;
  stale: boolean;
}

export interface HubDirectoryPage {
  items: HubDirectoryItem[];
  nextCursor: { hostId: string; id: string } | null;
}
