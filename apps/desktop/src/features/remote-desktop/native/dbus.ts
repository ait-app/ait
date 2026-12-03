import { Message, type MessageBus, MessageType, type Variant } from "@particle/dbus-next";
import type { Duplex } from "node:stream";

const dbus = "org.freedesktop.DBus";
const dbusPath = "/org/freedesktop/DBus";

export type Properties = Record<string, Variant<unknown>>;

/** One private bus connection per local offer. Closing it releases all its portal objects. */
export class DesktopBus {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private owner = "";

  constructor(
    private readonly bus: MessageBus,
    private readonly onLost: () => void,
  ) {
    // dbus-next emits bus 'error' for transport errors, but does not forward a clean EOF.
    const { stream } = (bus as MessageBus & { _connection: { stream: Duplex } })._connection;
    this.bus.on("error", () => this.revoke());
    stream.once("close", () => this.revoke());
    stream.once("end", () => this.revoke());
  }

  revoke() {
    if (this.signal.aborted) return;
    this.close();
    this.onLost();
  }

  close() {
    if (this.signal.aborted) return;
    this.controller.abort();
    this.bus.disconnect();
  }

  /** Bind all signal handling and subsequent calls to this particular service owner. */
  async watch(
    service: string,
    namespace: string,
    onSignal: (message: Message) => void,
    activate = false,
  ) {
    if (activate) {
      await this.call(service, namespace, "org.freedesktop.DBus.Peer", "Ping");
    }
    this.bus.on("message", (message) => {
      if (this.signal.aborted || message.type !== MessageType.SIGNAL) return;
      if (
        message.sender === dbus &&
        message.path === dbusPath &&
        message.interface === dbus &&
        message.member === "NameOwnerChanged" &&
        message.body[0] === service
      ) {
        this.revoke();
      } else if (this.owner && message.sender === this.owner) {
        onSignal(message);
      }
    });
    await this.call(dbus, dbusPath, dbus, "AddMatch", "s", [
      `type='signal',sender='${dbus}',path='${dbusPath}',interface='${dbus}',member='NameOwnerChanged',arg0='${service}'`,
    ]);
    const reply = await this.call(dbus, dbusPath, dbus, "GetNameOwner", "s", [service]);
    const [owner] = reply.body;
    if (
      typeof owner !== "string" ||
      !owner.startsWith(":") ||
      !reply.destination?.startsWith(":")
    ) {
      throw new Error("D-Bus service owner is unavailable");
    }
    this.owner = owner;
    await this.call(dbus, dbusPath, dbus, "AddMatch", "s", [
      `type='signal',sender='${owner}',path_namespace='${namespace}'`,
    ]);
    return reply.destination;
  }

  async method(path: string, iface: string, member: string, signature = "", body: unknown[] = []) {
    return (await this.call(this.owner, path, iface, member, signature, body)).body as unknown[];
  }

  private async call(
    destination: string,
    path: string,
    iface: string,
    member: string,
    signature = "",
    body: unknown[] = [],
  ) {
    this.signal.throwIfAborted();
    const pending = this.bus.call(
      new Message({ destination, path, interface: iface, member, signature, body }),
    );
    // dbus-next leaves an unanswered method pending when the transport closes.
    const reply = await new Promise<Message | null>((resolve, reject) => {
      const stopped = () => reject(this.signal.reason);
      this.signal.addEventListener("abort", stopped, { once: true });
      if (this.signal.aborted) stopped();
      void pending
        .then(resolve, reject)
        .finally(() => this.signal.removeEventListener("abort", stopped));
    });
    if (
      !reply ||
      (destination.startsWith(":") && reply.sender !== destination) ||
      (destination === dbus && reply.sender !== dbus)
    ) {
      throw new Error("Unexpected D-Bus reply");
    }
    return reply;
  }
}
