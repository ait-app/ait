import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { watchLinuxSession } from "./session-lock";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

function start() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  const ready = vi.fn();
  const revoked = vi.fn();
  const stop = watchLinuxSession("/fixture/aitd", ready, revoked);
  return { child, ready, revoked, stop };
}

it("shows approval only after readiness, then revokes the offer once on lock", () => {
  const { child, ready, revoked } = start();
  child.stdout.write("rea");
  expect(ready).not.toHaveBeenCalled();
  child.stdout.write("dy\n");
  expect(ready).toHaveBeenCalledTimes(1);
  child.emit("exit", 0);
  child.emit("exit", 0);
  expect(revoked).toHaveBeenCalledTimes(1);
  expect(child.stdin.destroyed).toBe(true);
});

it("rejects the offer if monitoring fails before approval", () => {
  const { child, ready, revoked } = start();
  child.emit("error", new Error("monitor unavailable"));
  child.stdout.write("ready\n");
  expect(ready).not.toHaveBeenCalled();
  expect(revoked).toHaveBeenCalledOnce();
});

it("closes its monitor on teardown and ignores late events from that offer", () => {
  const { child, ready, revoked, stop } = start();
  stop();
  stop();
  child.stdout.write("ready\n");
  child.emit("exit", 0);
  expect(child.kill).toHaveBeenCalledOnce();
  expect(ready).not.toHaveBeenCalled();
  expect(revoked).not.toHaveBeenCalled();
});
