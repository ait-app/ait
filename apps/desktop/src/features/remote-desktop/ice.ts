import { createHmac, randomUUID } from "node:crypto";

// An explicitly configured self-hosted relay takes precedence over account service discovery.
export function desktopIceServers(
  env: NodeJS.ProcessEnv,
  published: RTCIceServer[] = [],
): RTCIceServer[] {
  if (
    env.AIT_DESKTOP_STUN_URL === undefined &&
    env.AIT_DESKTOP_TURN_URLS === undefined &&
    env.AIT_DESKTOP_TURN_SECRET === undefined
  ) {
    return published;
  }
  const relayUrls = (env.AIT_DESKTOP_TURN_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  const stun = env.AIT_DESKTOP_STUN_URL?.trim();
  const servers: RTCIceServer[] = [];
  if (stun && /^stuns?:[^\s@]+$/i.test(stun)) servers.push({ urls: [stun] });
  if (
    relayUrls.length &&
    env.AIT_DESKTOP_TURN_SECRET &&
    relayUrls.length <= 4 &&
    relayUrls.every((url) => /^turns?:[^\s@]+$/i.test(url))
  ) {
    const username = `${Math.floor(Date.now() / 1000) + 3600}:${randomUUID()}`;
    const credential = createHmac("sha1", env.AIT_DESKTOP_TURN_SECRET)
      .update(username)
      .digest("base64");
    servers.push({ urls: relayUrls, username, credential });
  }
  return servers;
}
