import { systemBus, Variant } from "@particle/dbus-next";
import { expect, it, vi } from "vitest";
import { watchLinuxSession } from "./linux-session.js";
import { fakeBus } from "./tests/dbus.js";

vi.mock("@particle/dbus-next", async (original) => ({
  ...(await original<typeof import("@particle/dbus-next")>()),
  systemBus: vi.fn(),
}));
const path = "/org/freedesktop/login1/session/ait";
const session = "org.freedesktop.login1.Session";
const properties = "org.freedesktop.DBus.Properties";

function setup(lockDuringLookup = false, active = true) {
  const transport = fakeBus((message) => {
    if (message.member === "GetSessionByPID") {
      if (lockDuringLookup) {
        transport.signal(path, session, "Lock");
        transport.signal(path, session, "Unlock");
      }
      return [path];
    }
    if (message.member === "GetAll")
      return [
        {
          Active: new Variant("b", active),
          LockedHint: new Variant("b", false),
          Type: new Variant("s", "wayland"),
        },
      ];
    throw new Error("unexpected method " + message.member);
  });
  vi.mocked(systemBus).mockReturnValueOnce(transport.connection);
  const ready = Promise.withResolvers<void>();
  const revoked = Promise.withResolvers<void>();
  const onReady = vi.fn(ready.resolve);
  const onRevoked = vi.fn(revoked.resolve);
  const stop = watchLinuxSession(onReady, onRevoked);
  return { ...transport, stop, ready: ready.promise, revoked: revoked.promise, onReady, onRevoked };
}

it("subscribes before lookup and permanently rejects a quick lock and unlock during startup", async () => {
  const offer = setup(true);
  await offer.revoked;
  expect(offer.onReady).not.toHaveBeenCalled();
  expect(offer.bus.call.mock.calls.map(([message]) => message.member)).toEqual([
    "AddMatch",
    "GetNameOwner",
    "AddMatch",
    "GetSessionByPID",
  ]);
  expect(offer.bus.disconnect).toHaveBeenCalledOnce();
});

it("keeps an inactive session out of approval", async () => {
  const offer = setup(false, false);
  await offer.revoked;
  expect(offer.onReady).not.toHaveBeenCalled();
});

it.each(["lock", "invalidated", "removed", "service replaced", "socket closed"])(
  "revokes once on %s after the initial snapshot",
  async (reason) => {
    const offer = setup();
    await offer.ready;
    offer.signal(path, session, "Lock", [], ":1.99");
    offer.signal(path + "_other", session, "Lock");
    expect(offer.onRevoked).not.toHaveBeenCalled();
    if (reason === "lock") offer.signal(path, session, "Lock");
    if (reason === "invalidated")
      offer.signal(path, properties, "PropertiesChanged", [session, {}, ["Active"]]);
    if (reason === "removed")
      offer.signal("/org/freedesktop/login1", "org.freedesktop.login1.Manager", "SessionRemoved", [
        "ait",
        path,
      ]);
    if (reason === "service replaced")
      offer.signal(
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "NameOwnerChanged",
        ["org.freedesktop.login1", ":1.10", ":1.99"],
        "org.freedesktop.DBus",
      );
    if (reason === "socket closed") offer.bus._connection.stream.emit("end");
    await offer.revoked;
    offer.stop();
    expect(offer.onRevoked).toHaveBeenCalledOnce();
    expect(offer.bus.disconnect).toHaveBeenCalledOnce();
  },
);
