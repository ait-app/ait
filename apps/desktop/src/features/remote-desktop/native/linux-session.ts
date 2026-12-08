import { DBusError, type Message, systemBus } from "@particle/dbus-next";
import { DesktopBus, type Properties } from "./dbus.js";

const login = "org.freedesktop.login1";
const managerPath = "/org/freedesktop/login1";
const manager = login + ".Manager";
const session = login + ".Session";
const properties = "org.freedesktop.DBus.Properties";
const watched = ["LockedHint", "Active", "Type", "CanLock"];

function endedSession(message: Message): string | undefined {
  if (
    message.path === managerPath &&
    message.interface === manager &&
    message.member === "SessionRemoved"
  ) {
    return message.body[1];
  }
  if (message.interface === session && message.member === "Lock") return message.path;
  if (message.interface === properties && message.member === "PropertiesChanged") {
    const [iface, changed, invalidated] = message.body;
    if (
      iface === session &&
      (!changed ||
        typeof changed !== "object" ||
        !Array.isArray(invalidated) ||
        watched.some((key) => Object.hasOwn(changed, key) || invalidated.includes(key)))
    ) {
      return message.path;
    }
  }
  return undefined;
}

async function currentSession(bus: DesktopBus): Promise<string> {
  let path: unknown;
  try {
    [path] = await bus.method(managerPath, manager, "GetSessionByPID", "u", [process.pid]);
  } catch (error) {
    // A graphical application launched by the systemd user manager may sit outside the login scope.
    if (!(error instanceof DBusError) || error.type !== login + ".NoSessionForPID") throw error;
    const id = process.env.XDG_SESSION_ID;
    if (!id || id === "auto" || id === "self") throw new Error("Missing graphical session ID");
    [path] = await bus.method(managerPath, manager, "GetSession", "s", [id]);
    if (typeof path !== "string") throw new Error("Missing logind session");
    const [user] = await bus.method(path, properties, "Get", "ss", [session, "User"]);
    const uid = process.getuid?.();
    const value = (user as Properties[string])?.value;
    if (uid === undefined || !Array.isArray(value) || value[0] !== uid) {
      throw new Error("The graphical session belongs to another user");
    }
  }
  if (typeof path !== "string" || !path.startsWith(managerPath + "/session/")) {
    throw new Error("Invalid logind session");
  }
  return path;
}

async function monitor(bus: DesktopBus, onReady: () => void) {
  let path: string | undefined;
  const ended = new Set<string>();
  await bus.watch(login, managerPath, (message) => {
    const affected = endedSession(message);
    if (!affected) return;
    if (path === affected) bus.revoke();
    else if (!path) {
      // A lock followed immediately by an unlock can precede the session lookup's reply.
      ended.add(affected);
      if (ended.size > 128) bus.revoke();
    }
  });
  path = await currentSession(bus);
  if (ended.has(path)) throw new Error("The graphical session changed");
  ended.clear();
  const [reply] = await bus.method(path, properties, "GetAll", "s", [session]);
  const state = reply as Properties;
  if (
    (state.Type?.value !== "x11" && state.Type?.value !== "wayland") ||
    state.Active?.value !== true ||
    state.LockedHint?.value !== false ||
    ("CanLock" in state && state.CanLock.value !== true)
  ) {
    throw new Error("The graphical session is unavailable");
  }
  bus.signal.throwIfAborted();
  onReady();
}

/** Each offer requires a fresh snapshot plus continuous monitoring of the same logind session. */
export function watchLinuxSession(onReady: () => void, onRevoked: () => void): () => void {
  let bus: DesktopBus | undefined;
  let stopped = false;
  void Promise.resolve()
    .then(async () => {
      if (stopped) return;
      bus = new DesktopBus(systemBus(), revoke);
      await monitor(bus, onReady);
    })
    .catch(revoke);
  function stop() {
    stopped = true;
    bus?.close();
  }
  function revoke() {
    if (stopped) return;
    stop();
    onRevoked();
  }
  return stop;
}
