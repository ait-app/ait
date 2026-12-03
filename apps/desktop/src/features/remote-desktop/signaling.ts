import { isIPv6 } from "node:net";
import { isRecord } from "../../is-record.js";

export interface DesktopOffer {
  nodeId: string;
  sessionId: string;
  offer: string;
  control: boolean;
  iceServers: RTCIceServer[];
}

export type DesktopCloseCode =
  | "closed"
  | "desktop_denied"
  | "desktop_unavailable"
  | "resource_exhausted";
export interface DesktopHostReply {
  answer(answer: string): Promise<void>;
  close(code: DesktopCloseCode): void;
}

export function validUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)
  );
}

export function validDescription(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value) <= 128 * 1024 &&
    /^v=0(?:\r?\n|$)/.test(value) &&
    !value.includes("\0")
  );
}

function validIceUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512 || /\s/.test(value)) return false;
  const parts =
    /^(stun|stuns|turn|turns):(\[[a-fA-F\d:.]+\]|[a-zA-Z\d.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(
      value,
    );
  if (!parts) return false;
  const [, scheme, host, port, transport] = parts;
  return (
    (!host.startsWith("[") || isIPv6(host.slice(1, -1))) &&
    (!port || (Number(port) > 0 && Number(port) <= 65535)) &&
    (!transport || scheme.startsWith("turn"))
  );
}

function validCredential(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value) <= 512 &&
    !Array.from(value).some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  );
}

/** Only the authenticated center provides ICE servers to either Chromium endpoint. */
export function readIceGrant(value: unknown): { iceServers: RTCIceServer[]; expiresAt: number } {
  if (
    !isRecord(value) ||
    !Array.isArray(value.iceServers) ||
    value.iceServers.length > 4 ||
    typeof value.expiresAt !== "number" ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt < 0 ||
    (value.iceServers.length > 0 && value.expiresAt <= Math.floor(Date.now() / 1000))
  ) {
    throw new Error("desktop_unavailable");
  }
  const iceServers = value.iceServers.map((server: unknown) => {
    if (
      !isRecord(server) ||
      !Array.isArray(server.urls) ||
      server.urls.length < 1 ||
      server.urls.length > 4 ||
      !server.urls.every(validIceUrl)
    )
      throw new Error("desktop_unavailable");
    const urls: string[] = server.urls;
    if (urls.some((url) => url.toLowerCase().startsWith("turn"))) {
      if (!validCredential(server.username) || !validCredential(server.credential))
        throw new Error("desktop_unavailable");
      return { urls, username: server.username, credential: server.credential };
    }
    return { urls };
  });
  return { iceServers, expiresAt: value.expiresAt };
}
