import { TerminalStreamOpcode } from "@ait/protocol/binary-frames/index";
import { describe, expect, test } from "vitest";

import { TerminalStreamRouter, type TerminalStreamEvent } from "./terminal-stream-router.js";

describe("terminal-stream-router", () => {
  test("routes restore frames as restore events", () => {
    const router = new TerminalStreamRouter();
    const events: TerminalStreamEvent[] = [];
    const payload = new TextEncoder().encode("restored screen");

    router.attach("subscription-1", "term-1", 7, (event) => events.push(event));
    router.handleFrame({
      opcode: TerminalStreamOpcode.Restore,
      slot: 7,
      payload,
    });

    expect(events).toEqual([
      {
        terminalId: "term-1",
        subscriptionId: "subscription-1",
        type: "restore",
        data: payload,
      },
    ]);
  });
});

test("two registrations for one terminal retain independent slots and release", () => {
  const router = new TerminalStreamRouter();
  const a: TerminalStreamEvent[] = [];
  const b: TerminalStreamEvent[] = [];
  const releaseA = router.attach("subscription-a", "same-terminal", 1, (event) => a.push(event));
  router.attach("subscription-b", "same-terminal", 2, (event) => b.push(event));
  const payload = new TextEncoder().encode("output");
  router.handleFrame({ opcode: TerminalStreamOpcode.Output, slot: 1, payload });
  router.handleFrame({ opcode: TerminalStreamOpcode.Output, slot: 2, payload });
  expect(a).toEqual([expect.objectContaining({ subscriptionId: "subscription-a" })]);
  expect(b).toEqual([expect.objectContaining({ subscriptionId: "subscription-b" })]);
  releaseA();
  router.handleFrame({ opcode: TerminalStreamOpcode.Output, slot: 1, payload });
  router.handleFrame({ opcode: TerminalStreamOpcode.Output, slot: 2, payload });
  expect(a).toHaveLength(1);
  expect(b).toHaveLength(2);
});

test("legacy listeners share a terminal slot without releasing each other", () => {
  const router = new TerminalStreamRouter();
  const received: string[] = [];
  const release = router.attach("first", "terminal", 1, () => received.push("first"));
  router.attach("second", "terminal", 1, () => received.push("second"));
  const frame = {
    opcode: TerminalStreamOpcode.Output,
    slot: 1,
    payload: new TextEncoder().encode("bytes"),
  };
  router.handleFrame(frame);
  expect(received).toEqual(["first", "second"]);
  release();
  router.handleFrame(frame);
  expect(received).toEqual(["first", "second", "second"]);
});

test("a stale detach after clearSlots leaves the slot's new registration in place", () => {
  const router = new TerminalStreamRouter();
  const events: TerminalStreamEvent[] = [];
  const detachStale = router.attach("subscription-a", "terminal-a", 1, () => {});
  router.clearSlots();
  router.attach("subscription-b", "terminal-b", 1, (event) => events.push(event));
  detachStale();
  router.handleFrame({
    opcode: TerminalStreamOpcode.Output,
    slot: 1,
    payload: new TextEncoder().encode("output"),
  });
  expect(events).toEqual([expect.objectContaining({ subscriptionId: "subscription-b" })]);
});

function resizeFrame(slot: number, payload: string) {
  return {
    opcode: TerminalStreamOpcode.Resize,
    slot,
    payload: new TextEncoder().encode(payload),
  };
}

test("a size change is announced before the screen restored at that size", () => {
  const router = new TerminalStreamRouter();
  const events: TerminalStreamEvent[] = [];
  const passive: TerminalStreamEvent[] = [];
  const restored = new TextEncoder().encode("restored at the new size");
  router.onEvent((event) => passive.push(event));
  router.attach("subscription-1", "term-1", 7, (event) => events.push(event));

  router.handleFrame(resizeFrame(7, '{"rows":30,"cols":100}'));
  router.handleFrame({ opcode: TerminalStreamOpcode.Restore, slot: 7, payload: restored });

  const identity = { terminalId: "term-1", subscriptionId: "subscription-1" };
  const expected = [
    { ...identity, type: "resize", rows: 30, cols: 100 },
    { ...identity, type: "restore", data: restored },
  ];
  expect(events).toEqual(expected);
  expect(passive).toEqual(expected);
});

test("a size change reaches only the stream whose terminal changed size", () => {
  const router = new TerminalStreamRouter();
  const resized: TerminalStreamEvent[] = [];
  const other: TerminalStreamEvent[] = [];
  router.attach("subscription-a", "terminal-a", 1, (event) => resized.push(event));
  router.attach("subscription-b", "terminal-b", 2, (event) => other.push(event));

  router.handleFrame(resizeFrame(1, '{"rows":12,"cols":40}'));
  router.handleFrame(resizeFrame(9, '{"rows":50,"cols":50}'));

  expect(resized).toEqual([
    {
      terminalId: "terminal-a",
      subscriptionId: "subscription-a",
      type: "resize",
      rows: 12,
      cols: 40,
    },
  ]);
  expect(other).toEqual([]);
});

test("a malformed size change is dropped and the stream keeps flowing", () => {
  const router = new TerminalStreamRouter();
  const events: TerminalStreamEvent[] = [];
  router.attach("subscription-1", "term-1", 3, (event) => events.push(event));

  for (const payload of [
    "",
    "not json",
    "null",
    "[30,100]",
    '{"rows":30}',
    '{"rows":0,"cols":100}',
    '{"rows":30,"cols":-1}',
    '{"rows":30.5,"cols":100}',
    '{"rows":"30","cols":"100"}',
    '{"rows":1e400,"cols":100}',
  ]) {
    router.handleFrame(resizeFrame(3, payload));
  }
  const output = new TextEncoder().encode("still here");
  router.handleFrame({ opcode: TerminalStreamOpcode.Output, slot: 3, payload: output });

  expect(events).toEqual([
    { terminalId: "term-1", subscriptionId: "subscription-1", type: "output", data: output },
  ]);
});
