import { sessionBus, Variant } from "@particle/dbus-next";
import { expect, it, vi } from "vitest";
import { fakeBus } from "./tests/dbus.js";
import { openWaylandInput } from "./wayland.js";

const displays = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ screen: { getAllDisplays: displays } }));
vi.mock("@particle/dbus-next", async (original) => ({
  ...(await original<typeof import("@particle/dbus-next")>()),
  sessionBus: vi.fn(),
}));
const desktop = "/org/freedesktop/portal/desktop";
const area = { x: -100, y: 20, width: 100, height: 80 };
const monitor = {
  source_type: new Variant("u", 1),
  position: new Variant("(ii)", [-100, 20]),
  size: new Variant("(ii)", [100, 80]),
};

function setup(streams: unknown[] = [[42, monitor]], devices = 3, holdPicker = false) {
  const picker = Promise.withResolvers<void>();
  let session = "";
  const transport = fakeBus((message) => {
    if (message.member.startsWith("Notify")) return [];
    const options = message.body.at(-1);
    const handle = `${desktop}/request/1_20/${options.handle_token.value}`;
    let result = {};
    if (message.member === "CreateSession") {
      session = `${desktop}/session/1_20/${options.session_handle_token.value}`;
      result = { session_handle: new Variant("s", session) };
    }
    if (message.member === "Start") {
      picker.resolve();
      if (holdPicker) return [handle];
      result = { devices: new Variant("u", devices), streams: new Variant("a(ua{sv})", streams) };
    }
    // The portal may emit its Response before its method returns the request handle.
    transport.signal(handle, "org.freedesktop.portal.Request", "Response", [0, result]);
    return [handle];
  });
  vi.mocked(sessionBus).mockReturnValueOnce(transport.connection);
  const controller = new AbortController();
  const revoke = vi.fn();
  const input = openWaylandInput(area, controller.signal, revoke);
  return {
    ...transport,
    input,
    controller,
    revoke,
    picker: picker.promise,
    session: () => session,
  };
}

it("requires fresh portal consent, uses only the matched stream and revokes on portal close", async () => {
  const offer = setup();
  const input = await offer.input;
  const methods = offer.bus.call.mock.calls.map(([message]) => message);
  expect(
    methods
      .filter((message) => message.member === "SelectDevices" || message.member === "SelectSources")
      .map((message) => message.body[1]),
  ).toEqual([
    { handle_token: expect.any(Variant), types: new Variant("u", 3) },
    { handle_token: expect.any(Variant), types: new Variant("u", 1) },
  ]);
  await input.move(3, 5);
  expect(offer.bus.call).toHaveBeenLastCalledWith(
    expect.objectContaining({
      member: "NotifyPointerMotionAbsolute",
      body: [offer.session(), {}, 42, 3, 5],
    }),
  );
  await input.key("KeyA", true);
  expect(offer.bus.call).toHaveBeenLastCalledWith(
    expect.objectContaining({
      member: "NotifyKeyboardKeycode",
      body: [offer.session(), {}, 30, 1],
    }),
  );
  offer.signal(offer.session(), "org.freedesktop.portal.Session", "Closed", [{}]);
  expect(offer.revoke).toHaveBeenCalledOnce();
  await expect(input.move(3, 5)).rejects.toThrow();
  input.close();
  expect(offer.bus.disconnect).toHaveBeenCalledOnce();
});

it.each([
  ["another monitor", [[42, { ...monitor, position: new Variant("(ii)", [0, 20]) }]], 3],
  ["a window", [[42, { ...monitor, source_type: new Variant("u", 2) }]], 3],
  [
    "two monitors",
    [
      [42, monitor],
      [43, monitor],
    ],
    3,
  ],
  ["keyboard only", [[42, monitor]], 1],
] as const)("refuses control when the picker grants %s", async (_reason, streams, devices) => {
  const offer = setup([...streams], devices);
  await expect(offer.input).rejects.toThrow();
  expect(offer.bus.disconnect).toHaveBeenCalledOnce();
});

it("accepts a monitor without portal position only when it matches the sole physical display", async () => {
  const single = { id: 4, bounds: area };
  const output = { source_type: monitor.source_type, size: monitor.size };
  displays.mockReturnValueOnce([single]);
  const input = await setup([[42, output]]).input;
  input.close();

  for (const inventory of [
    [],
    [single, { ...single, id: 5 }],
    [{ ...single, id: -1 }],
    [{ ...single, bounds: { ...area, x: 0 } }],
  ]) {
    displays.mockReturnValueOnce(inventory);
    await expect(setup([[42, output]]).input).rejects.toThrow(/selection/);
  }
  await expect(setup([[42, { size: monitor.size }]]).input).rejects.toThrow(/selection/);
  await expect(
    setup([[42, { ...output, size: new Variant("(ii)", [200, 80]) }]]).input,
  ).rejects.toThrow(/selection/);
});

it("releases a still-open portal picker when its local offer ends", async () => {
  const offer = setup(undefined, 3, true);
  await offer.picker;
  offer.controller.abort();
  await expect(offer.input).rejects.toThrow();
  expect(offer.bus.disconnect).toHaveBeenCalledOnce();
  expect(offer.revoke).not.toHaveBeenCalled();
});

it("allows held keys to be released on stop and blocks new presses", async () => {
  const offer = setup();
  const input = await offer.input;
  await input.key("KeyA", true);
  offer.controller.abort();
  expect(() => input.key("KeyB", true)).toThrow();
  await input.key("KeyA", false);
  expect(offer.bus.call).toHaveBeenLastCalledWith(
    expect.objectContaining({
      member: "NotifyKeyboardKeycode",
      body: [offer.session(), {}, 30, 0],
    }),
  );
  input.close();
  expect(offer.bus.disconnect).toHaveBeenCalledOnce();
});
