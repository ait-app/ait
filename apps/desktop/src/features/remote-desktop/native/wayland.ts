import { randomUUID } from "node:crypto";
import { screen } from "electron";
import { sessionBus, Variant } from "@particle/dbus-next";
import { DesktopBus, type Properties } from "./dbus.js";
import { evdevKey } from "./keys.js";
import type { NativeInput, ScreenArea } from "./types.js";

const desktop = "/org/freedesktop/portal/desktop";
const portal = "org.freedesktop.portal.";
const remote = portal + "RemoteDesktop";
const cast = portal + "ScreenCast";
const devices = 3; // KEYBOARD | POINTER
const monitor = 1;

function handleToken() {
  return "ait_" + randomUUID().replaceAll("-", "");
}

function matchesPosition(info: Properties, area: ScreenArea): boolean {
  if (info.position !== undefined) {
    const position = info.position.value;
    return Array.isArray(position) && position[0] === area.x && position[1] === area.y;
  }
  // The portal's position is optional. KDE reports only type and size for an output.
  // Without a position, only the sole physical display can be identified.
  if (info.source_type?.value !== monitor) return false;
  const displays = screen.getAllDisplays();
  if (displays.length !== 1) return false;
  const { id, bounds } = displays[0];
  return (
    id !== -1 &&
    id !== -10 &&
    bounds.x === area.x &&
    bounds.y === area.y &&
    bounds.width === area.width &&
    bounds.height === area.height
  );
}

function selectedStream(result: Properties, area: ScreenArea): number {
  const streams = result.streams?.value;
  const granted = result.devices?.value;
  if (
    typeof granted !== "number" ||
    (granted & devices) !== devices ||
    !Array.isArray(streams) ||
    streams.length !== 1 ||
    !Array.isArray(streams[0])
  ) {
    throw new Error("Desktop control requires keyboard, pointer and one monitor");
  }
  const [id, info] = streams[0] as [number, Properties];
  const size = info?.size?.value;
  // Older portals omit source_type; SelectSources only requested physical monitors.
  if (
    !Number.isInteger(id) ||
    id <= 0 ||
    id >= 0xffffffff ||
    (info?.source_type !== undefined && info.source_type.value !== monitor) ||
    !Array.isArray(size) ||
    size[0] !== area.width ||
    size[1] !== area.height ||
    !matchesPosition(info, area)
  ) {
    throw new Error("Portal selection differs from the captured monitor");
  }
  return id;
}

/** The local portal picker grants keyboard/pointer access for this offer only. */
export async function openWaylandInput(
  area: ScreenArea,
  signal: AbortSignal,
  onRevoked: () => void,
): Promise<NativeInput> {
  signal.throwIfAborted();
  const bus = new DesktopBus(sessionBus(), onRevoked);
  let session = "";
  let pending:
    | { path: string; resolve: (result: Properties) => void; reject: (error: Error) => void }
    | undefined;
  let active = false;
  let sending = false;
  let releaseDeadline: NodeJS.Timeout | undefined;
  const close = () => bus.close();
  const abort = () => {
    if (!active || sending) return close();
    // The input queue releases held keys and buttons before closing an idle backend.
    // Destroy its virtual devices even if the compositor stalls during those releases.
    releaseDeadline = setTimeout(close, 1000);
    releaseDeadline.unref();
  };
  signal.addEventListener("abort", abort, { once: true });
  bus.signal.addEventListener(
    "abort",
    () => {
      signal.removeEventListener("abort", abort);
      clearTimeout(releaseDeadline);
      pending?.reject(new Error("Portal request closed"));
    },
    { once: true },
  );
  try {
    const caller = await bus.watch(
      portal + "Desktop",
      desktop,
      (message) => {
        if (
          session &&
          message.path === session &&
          message.interface === portal + "Session" &&
          message.member === "Closed"
        ) {
          bus.revoke();
        } else if (
          pending &&
          message.path === pending.path &&
          message.interface === portal + "Request" &&
          message.member === "Response"
        ) {
          const [status, response] = message.body;
          if (status === 0) pending.resolve(response);
          else pending.reject(new Error("Portal permission was not granted"));
        }
      },
      true,
    );
    const sender = caller.slice(1).replaceAll(".", "_");
    const sessionToken = handleToken();
    session = `${desktop}/session/${sender}/${sessionToken}`;

    async function request(
      iface: string,
      member: string,
      signature: string,
      args: unknown[],
      options: Properties,
    ) {
      const token = handleToken();
      const path = `${desktop}/request/${sender}/${token}`;
      // Install the handler before calling: Response can precede the method reply.
      const response = new Promise<Properties>((resolve, reject) => {
        pending = { path, resolve, reject };
      });
      const method = bus
        .method(desktop, iface, member, signature, [
          ...args,
          { ...options, handle_token: new Variant("s", token) },
        ])
        .then(([handle]) => {
          if (handle !== path) throw new Error("Unexpected portal request handle");
        });
      try {
        return (await Promise.all([response, method]))[0];
      } finally {
        pending = undefined;
      }
    }

    const created = await request(remote, "CreateSession", "a{sv}", [], {
      session_handle_token: new Variant("s", sessionToken),
    });
    if (created.session_handle?.value !== session)
      throw new Error("Unexpected portal session handle");
    await request(remote, "SelectDevices", "oa{sv}", [session], {
      types: new Variant("u", devices),
    });
    await request(cast, "SelectSources", "oa{sv}", [session], { types: new Variant("u", monitor) });
    const started = await request(remote, "Start", "osa{sv}", [session, ""], {});
    const stream = selectedStream(started, area);
    bus.signal.throwIfAborted();
    active = true;
    async function notify(
      member: string,
      signature: string,
      args: unknown[],
      options: Properties = {},
    ) {
      sending = true;
      try {
        await bus.method(desktop, remote, member, "oa{sv}" + signature, [
          session,
          options,
          ...args,
        ]);
      } finally {
        sending = false;
      }
    }
    return {
      move(x, y) {
        signal.throwIfAborted();
        if (!(x >= 0 && x < area.width && y >= 0 && y < area.height)) {
          throw new Error("Pointer position outside the selected monitor");
        }
        return notify("NotifyPointerMotionAbsolute", "udd", [stream, x, y]);
      },
      button(button, down) {
        if (down) signal.throwIfAborted();
        else if (bus.signal.aborted) return;
        const code = [0x110, 0x112, 0x111][button];
        if (code === undefined) throw new Error("Unsupported pointer button");
        return notify("NotifyPointerButton", "iu", [code, Number(down)]);
      },
      key(code, down) {
        if (down) signal.throwIfAborted();
        else if (bus.signal.aborted) return;
        const key = evdevKey(code);
        if (key !== undefined) return notify("NotifyKeyboardKeycode", "iu", [key, Number(down)]);
        return;
      },
      async wheel(dx, dy) {
        signal.throwIfAborted();
        await notify("NotifyPointerAxis", "dd", [dx, dy]);
        signal.throwIfAborted();
        await notify("NotifyPointerAxis", "dd", [0, 0], { finish: new Variant("b", true) });
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
