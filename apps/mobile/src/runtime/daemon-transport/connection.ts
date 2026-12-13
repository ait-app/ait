import { buildDesktopDaemonTransportUrl } from "@/desktop/daemon/desktop-daemon-transport";
import type { DesktopDaemonTransportTarget } from "@/desktop/daemon/desktop-daemon";
import { createWebSocketTransportFactory } from "@ait/client/internal/daemon-client-websocket-transport";
import { buildDaemonWebSocketUrl } from "@/utils/daemon-endpoints";
import { isWeb } from "@/constants/platform";
import { createAppWebSocketFactory } from "../websocket-factory";
import { createBrowserDaemonTransportFactory } from "./browser-transport";
import type { TransportFactory } from "@ait/client/internal/protocol/types";
import { createAccountRelayTransportFactory } from "./account-transport";
import type { HubShareResourceKind } from "@ait/client/internal/hub";

export function buildAccountRelayClientConfig(connection: {
  hostId: string;
  center: string;
  shareId?: string;
  nodeId?: string;
  shareResourceKind?: HubShareResourceKind;
  sharePermission?: string;
}) {
  // A restricted node connection uses the scoped project's directory protocol.
  const scope: HubShareResourceKind =
    connection.shareResourceKind === "node" &&
    connection.sharePermission &&
    connection.sharePermission !== "operate"
      ? "project"
      : (connection.shareResourceKind ?? "workspace");
  const query = new URLSearchParams({ center: connection.center });
  if (connection.shareId && connection.nodeId) {
    query.set("share", connection.shareId);
    query.set("node", connection.nodeId);
  }
  return {
    url: `ait+desktop://account-relay/${connection.hostId}?${query}`,
    connectTimeoutMs: 45_000,
    reconnect: { baseDelayMs: 500, maxDelayMs: 30_000 },
    transportFactory: createAccountRelayTransportFactory,
    guestScope: connection.shareId ? scope : undefined,
  };
}

/** Shared by the host probe and the long-lived runtime; password is the Rust Bearer token. */
export function buildDaemonClientConfig(
  connection: { endpoint: string; useTls?: boolean; password?: string },
  desktopTransport: TransportFactory | null,
) {
  const url = new URL(
    buildDaemonWebSocketUrl(connection.endpoint, {
      useTls: connection.useTls ?? false,
    }),
  );
  url.pathname = "/v1/ws";
  const nativeTransport = createWebSocketTransportFactory(createAppWebSocketFactory());
  const base: TransportFactory =
    desktopTransport ?? (isWeb ? createBrowserDaemonTransportFactory() : nativeTransport);
  return {
    url: url.toString(),
    ...(connection.password ? { password: connection.password } : {}),
    transportFactory: base,
  };
}

/** SSH carries the same Rust protocol and Bearer authentication as direct TCP. */
export function buildSshDaemonClientConfig(
  connection: { host: string; sshPort?: number; daemonPort?: number; password?: string },
  desktopTransport: TransportFactory | null | undefined,
  buildUrl: (target: DesktopDaemonTransportTarget) => string = buildDesktopDaemonTransportUrl,
) {
  if (!desktopTransport) throw new Error("Remote SSH is only available in the desktop app.");
  if (!connection.password || !/^[\x21-\x7e]{32,256}$/.test(connection.password)) {
    throw new Error("Rust daemon requires a 32–256 character Bearer token");
  }
  return {
    url: buildUrl({
      transportType: "ssh",
      host: connection.host,
      ...(connection.sshPort !== undefined ? { sshPort: connection.sshPort } : {}),
      ...(connection.daemonPort !== undefined ? { daemonPort: connection.daemonPort } : {}),
    }),
    password: connection.password,
    transportFactory: desktopTransport,
  };
}
