import { systemPreferences } from "electron";
import koffi from "koffi";
import { macKey } from "./keys.js";
import type { NativeInput, ScreenArea } from "./types.js";

// Indexed by DOM button (left, middle, right). Quartz numbers the right button second.
const mouse = [
  { button: 0, down: 1, up: 2, drag: 6 },
  { button: 2, down: 25, up: 26, drag: 27 },
  { button: 1, down: 3, up: 4, drag: 7 },
] as const;
const modifier = new Map([
  ["ShiftLeft", 1n << 17n],
  ["ShiftRight", 1n << 17n],
  ["ControlLeft", 1n << 18n],
  ["ControlRight", 1n << 18n],
  ["AltLeft", 1n << 19n],
  ["AltRight", 1n << 19n],
  ["MetaLeft", 1n << 20n],
  ["MetaRight", 1n << 20n],
]);
const modifierMask = [...modifier.values()].reduce((all, flag) => all | flag, 0n);

function loadQuartz() {
  const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
  const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
  const point = koffi.struct({ x: "double", y: "double" });
  return {
    source: cg.func("void *CGEventSourceCreate(int32_t state)"),
    mouse: cg.func("CGEventCreateMouseEvent", "void *", ["void *", "uint32_t", point, "uint32_t"]),
    key: cg.func("void *CGEventCreateKeyboardEvent(void *source, uint16_t key, bool down)"),
    scroll: cg.func(
      "void *CGEventCreateScrollWheelEvent2(void *source, uint32_t units, uint32_t count, int32_t y, int32_t x, int32_t z)",
    ),
    setType: cg.func("void CGEventSetType(void *event, uint32_t type)"),
    setField: cg.func(
      "void CGEventSetIntegerValueField(void *event, uint32_t field, int64_t value)",
    ),
    getFlags: cg.func("uint64_t CGEventGetFlags(void *event)"),
    setFlags: cg.func("void CGEventSetFlags(void *event, uint64_t flags)"),
    post: cg.func("void CGEventPost(uint32_t tap, void *event)"),
    release: cf.func("void CFRelease(void *object)"),
  };
}

let library: ReturnType<typeof loadQuartz> | undefined;

export function openMacInput(area: ScreenArea): NativeInput {
  if (!systemPreferences.isTrustedAccessibilityClient(true)) {
    throw new Error(
      "Grant Ait Accessibility access in System Settings, then request control again",
    );
  }
  const quartz = (library ??= loadQuartz());
  let source: bigint | null = quartz.source(-1); // kCGEventSourceStatePrivate
  if (!source) throw new Error("Could not create a Quartz event source");
  let point = { x: area.x, y: area.y };
  const buttons = new Set<number>();
  const modifiers = new Map<string, bigint>();
  let lastClick: { x: number; y: number; time: number; button: number; count: number } | undefined;

  function post(event: bigint | null, configure?: (event: bigint) => void) {
    if (!event) throw new Error("Could not create a Quartz input event");
    try {
      configure?.(event);
      let flags = BigInt(quartz.getFlags(event)) & ~modifierMask;
      for (const flag of modifiers.values()) flags |= flag;
      quartz.setFlags(event, flags);
      quartz.post(0, event); // kCGHIDEventTap
    } finally {
      quartz.release(event);
    }
  }

  return {
    move(x, y) {
      if (!source) return;
      point = { x: area.x + x, y: area.y + y };
      const drag = [0, 2, 1].find((button) => buttons.has(button));
      const event = drag === undefined ? undefined : mouse[drag];
      post(quartz.mouse(source, event?.drag ?? 5, point, event?.button ?? 0));
    },
    button(index, down) {
      const event = mouse[index];
      if (!source || !event) return;
      if (down) {
        const now = performance.now();
        const count =
          lastClick &&
          lastClick.button === index &&
          now - lastClick.time <= 500 &&
          Math.abs(lastClick.x - point.x) <= 4 &&
          Math.abs(lastClick.y - point.y) <= 4
            ? lastClick.count + 1
            : 1;
        lastClick = { ...point, button: index, time: now, count };
        buttons.add(index);
      } else {
        buttons.delete(index);
      }
      post(quartz.mouse(source, down ? event.down : event.up, point, event.button), (click) => {
        quartz.setField(click, 1, lastClick?.count ?? 1); // kCGMouseEventClickState
      });
    },
    key(code, down) {
      const key = macKey(code);
      if (!source || key === undefined) return;
      const flag = modifier.get(code);
      post(quartz.key(source, key, down), (event) => {
        if (flag === undefined) return;
        if (down) modifiers.set(code, flag);
        else modifiers.delete(code);
        quartz.setType(event, 12); // kCGEventFlagsChanged
      });
    },
    wheel(dx, dy) {
      if (source) post(quartz.scroll(source, 0, 2, -Math.round(dy), -Math.round(dx), 0));
    },
    close() {
      if (source) quartz.release(source);
      source = null;
    },
  };
}
