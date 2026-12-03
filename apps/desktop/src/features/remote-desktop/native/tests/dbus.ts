import { EventEmitter } from "node:events";
import { type Message, type MessageBus, MessageType } from "@particle/dbus-next";
import { vi } from "vitest";

export const owner = ":1.10";
export const caller = ":1.20";

/** A private in-memory transport. No test opens the desktop or system bus. */
export function fakeBus(handle: (message: Message) => unknown[] | Promise<unknown[]>) {
  const bus = Object.assign(new EventEmitter(), {
    _connection: { stream: new EventEmitter() },
    disconnect: vi.fn(),
    call: vi.fn(async (message: Message) => {
      let body: unknown[] = [];
      if (message.member === "GetNameOwner") body = [owner];
      else if (message.member !== "Ping" && message.member !== "AddMatch")
        body = await handle(message);
      return { sender: message.destination, destination: caller, body };
    }),
  });
  function signal(
    path: string,
    iface: string,
    member: string,
    body: unknown[] = [],
    sender = owner,
  ) {
    bus.emit("message", { type: MessageType.SIGNAL, sender, path, interface: iface, member, body });
  }
  return { bus, connection: bus as unknown as MessageBus, signal };
}
