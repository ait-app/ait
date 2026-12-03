import { z } from "zod";
import { evdevKey, macKey } from "./native/keys.js";
import type { NativeInput, ScreenArea } from "./native/types.js";

export function screenArea(
  display: Pick<Electron.Display, "bounds" | "nativeOrigin" | "scaleFactor">,
  physicalPixels: boolean,
): ScreenArea {
  if (!physicalPixels) return display.bounds;
  return {
    x: display.nativeOrigin.x,
    y: display.nativeOrigin.y,
    width: Math.round(display.bounds.width * display.scaleFactor),
    height: Math.round(display.bounds.height * display.scaleFactor),
  };
}

export function isWayland(): boolean {
  return (
    process.platform === "linux" &&
    (process.env.XDG_SESSION_TYPE === "wayland" || Boolean(process.env.WAYLAND_DISPLAY))
  );
}

type OpenInput = (
  area: ScreenArea,
  signal: AbortSignal,
  revoked: () => void,
) => Promise<NativeInput>;

const openPlatform: OpenInput = async (area, signal, revoked) => {
  if (process.platform === "darwin") {
    const { openMacInput } = await import("./native/macos.js");
    signal.throwIfAborted();
    return openMacInput(area);
  }
  if (isWayland()) {
    const { openWaylandInput } = await import("./native/wayland.js");
    signal.throwIfAborted();
    return openWaylandInput(area, signal, revoked);
  }
  if (process.platform === "linux") {
    const { openX11Input } = await import("./native/x11.js");
    signal.throwIfAborted();
    return openX11Input(area);
  }
  throw new Error("Desktop control is unavailable on this platform");
};

const eventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pointer"), x: z.number(), y: z.number() }),
  z.strictObject({ type: z.literal("button"), button: z.int().min(0).max(2), down: z.boolean() }),
  z.strictObject({ type: z.literal("key"), code: z.string(), down: z.boolean() }),
  z.strictObject({ type: z.literal("wheel"), dx: z.number(), dy: z.number() }),
  z.strictObject({ type: z.literal("reset") }),
]);
type DesktopEvent = z.infer<typeof eventSchema>;

// One session owns the pressed keys and buttons. A pending portal round trip may outlive
// the viewer, so stop accepting input synchronously and release held inputs in order.
export function startNativeInput(
  area: ScreenArea,
  failed: () => void,
  open: OpenInput = openPlatform,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let backend: NativeInput | undefined;
  const held = new Set<string | number>();
  let cursor: { x: number; y: number } | undefined;
  let pending = 0;
  let move: { event: DesktopEvent } | undefined;
  let closing: Promise<void> | undefined;
  const started = open(area, signal, revoke).then((input) => {
    backend = input;
  });
  let queue = started.catch(() => {});

  function sendPress(press: string | number, down: boolean) {
    return typeof press === "string" ? backend!.key(press, down) : backend!.button(press, down);
  }
  async function release() {
    cursor = undefined;
    let failure: unknown;
    for (const press of [...held].reverse()) {
      try {
        await sendPress(press, false);
        held.delete(press);
      } catch (error) {
        failure = error;
      }
    }
    if (failure) throw failure;
  }
  async function apply(event: DesktopEvent) {
    if (signal.aborted || !backend) return;
    if (event.type === "reset") return release();
    if (event.type === "pointer") {
      cursor = { x: event.x * (area.width - 1), y: event.y * (area.height - 1) };
      return backend.move(cursor.x, cursor.y);
    }
    if (event.type === "button" || event.type === "wheel") {
      if (!cursor) return;
      await backend.move(cursor.x, cursor.y);
      if (signal.aborted) return;
      if (event.type === "wheel") {
        return backend.wheel(
          Math.max(-1024, Math.min(1024, event.dx)),
          Math.max(-1024, Math.min(1024, event.dy)),
        );
      }
    }
    const press = event.type === "key" ? event.code : event.button;
    if (typeof press === "string" && macKey(press) === undefined && evdevKey(press) === undefined)
      return;
    if (held.has(press) === event.down) return;
    if (event.down) held.add(press);
    await sendPress(press, event.down);
    if (!event.down) held.delete(press);
  }
  function stop(): Promise<void> {
    if (!closing) {
      closing = queue.then(async () => {
        try {
          await release();
        } finally {
          await backend?.close();
        }
      });
      controller.abort();
    }
    return closing;
  }
  function revoke() {
    if (signal.aborted) return;
    void stop().catch(() => {});
    failed();
  }
  // Portal input waits for a D-Bus round trip per event, so a queued move that has not
  // started yet takes the newest position; only events that cannot coalesce count to the cap.
  function write(value: unknown) {
    if (signal.aborted || !backend) return;
    let event: DesktopEvent;
    try {
      if (typeof value !== "string" || value.length > 256) throw new Error("Invalid desktop input");
      event = eventSchema.parse(JSON.parse(value));
    } catch {
      revoke();
      return;
    }
    if (event.type === "pointer") {
      if (event.x < 0 || event.x > 1 || event.y < 0 || event.y > 1) return queue;
      if (move) {
        move.event = event;
        return queue;
      }
    } else if (pending >= 128) {
      revoke();
      return;
    }
    const task = { event };
    const counted = event.type !== "pointer";
    if (counted) pending++;
    move = counted ? undefined : task;
    queue = queue
      .then(() => {
        if (move === task) move = undefined;
        return apply(task.event);
      })
      .catch(revoke)
      .finally(() => {
        if (counted) pending--;
      });
    return queue;
  }
  return { started, write, stop };
}
