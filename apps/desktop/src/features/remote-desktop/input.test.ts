import { expect, it, vi } from "vitest";
import { startNativeInput } from "./input.js";
import type { NativeInput } from "./native/types.js";

const area = { x: 50, y: 20, width: 101, height: 51 };
const pointer = { type: "pointer", x: 0.5, y: 1 };
const button = { type: "button", button: 0, down: true };
const shift = { type: "key", code: "ShiftLeft", down: true };

function fixture() {
  const events: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      events.push([name, ...args]);
    };
  const backend: NativeInput = {
    key: record("key"),
    button: record("button"),
    wheel: record("wheel"),
    move: record("move"),
    close: record("close"),
  };
  const failed = vi.fn();
  const session = startNativeInput(area, failed, async () => backend);
  const send = (event: object) => session.write(JSON.stringify(event));
  return { session, events, send, failed, backend };
}

it("uses coordinates within the shared monitor and releases held inputs in reverse order", async () => {
  const { session, send, events, failed } = fixture();
  await session.started;
  await send(button);
  await send({ ...pointer, x: -0.1 });
  await send({ type: "key", code: "constructor", down: true });
  expect(events).toEqual([]);
  await send(pointer);
  await send(shift);
  await send(shift);
  await send(button);
  await send({ type: "wheel", dx: -1400, dy: 1500 });
  await session.stop();
  expect(events).toEqual([
    ["move", 50, 50],
    ["key", "ShiftLeft", true],
    ["move", 50, 50],
    ["button", 0, true],
    ["move", 50, 50],
    ["wheel", -1024, 1024],
    ["button", 0, false],
    ["key", "ShiftLeft", false],
    ["close"],
  ]);
  expect(failed).not.toHaveBeenCalled();
});

it("resets the held keys and requires a new pointer position before a click", async () => {
  const { session, send, events } = fixture();
  await session.started;
  await send(pointer);
  await send(shift);
  await send({ type: "reset" });
  await send(button);
  await send({ ...shift, down: false });
  await session.stop();
  expect(events).toEqual([
    ["move", 50, 50],
    ["key", "ShiftLeft", true],
    ["key", "ShiftLeft", false],
    ["close"],
  ]);
});

it("discards a click and queued keys when sharing stops during an asynchronous move", async () => {
  const { session, send, events, backend } = fixture();
  await session.started;
  await send(pointer);
  const moving = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<void>();
  backend.move = () => {
    moving.resolve();
    return complete.promise;
  };
  void send(button);
  void send(shift);
  await moving.promise;
  const closed = session.stop();
  complete.resolve();
  await closed;
  await send(shift);
  expect(events).toEqual([["move", 50, 50], ["close"]]);
});

it("revokes malformed input and releases keys before closing", async () => {
  const { session, send, events, failed } = fixture();
  await session.started;
  await send(shift);
  await session.write('{"type":"key","code":"x","down":1}');
  await send(pointer);
  await session.stop();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(events).toEqual([["key", "ShiftLeft", true], ["key", "ShiftLeft", false], ["close"]]);
});

it("aborts a pending local permission request when the viewer leaves", async () => {
  const failed = vi.fn();
  const session = startNativeInput(
    area,
    failed,
    (_area, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  const denied = expect(session.started).rejects.toThrow();
  await session.stop();
  await denied;
  expect(failed).not.toHaveBeenCalled();
});

it("revokes a session when the native device cannot keep up with the input channel", async () => {
  const { backend, session, send, failed, events } = fixture();
  await session.started;
  const moving = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<void>();
  backend.move = () => {
    moving.resolve();
    return complete.promise;
  };
  void send(pointer);
  await moving.promise;
  for (let i = 0; i < 128; i++) void send(shift);
  void send(pointer);
  expect(failed).not.toHaveBeenCalled();
  void send(shift);
  expect(failed).toHaveBeenCalledTimes(1);
  complete.resolve();
  await session.stop();
  expect(events).toEqual([["close"]]);
});

it("keeps only the newest queued move during a pointer burst without reordering clicks", async () => {
  const { backend, session, send, failed, events } = fixture();
  await session.started;
  const moving = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<void>();
  backend.move = (x, y) => {
    events.push(["move", x, y]);
    moving.resolve();
    return complete.promise;
  };
  void send(pointer);
  await moving.promise;
  for (let i = 0; i < 150; i++) void send({ ...pointer, x: (i % 100) / 100 });
  void send({ ...pointer, x: 0.25 });
  void send(button);
  for (let i = 0; i < 150; i++) void send({ ...pointer, x: (i % 100) / 100 });
  void send({ ...pointer, x: 0.75 });
  const delivered = send({ ...button, down: false });
  expect(failed).not.toHaveBeenCalled();
  complete.resolve();
  await delivered;
  await session.stop();
  expect(failed).not.toHaveBeenCalled();
  expect(events).toEqual([
    ["move", 50, 50],
    ["move", 25, 50],
    ["move", 25, 50],
    ["button", 0, true],
    ["move", 75, 50],
    ["move", 75, 50],
    ["button", 0, false],
    ["close"],
  ]);
});
