import koffi from "koffi";
import { evdevKey } from "./keys.js";
import type { NativeInput, ScreenArea } from "./types.js";

function loadXcb() {
  const xcb = koffi.load("libxcb.so.1");
  const xtest = koffi.load("libxcb-xtest.so.0");
  const cookie = koffi.struct({ sequence: "unsigned int" });
  const screenIterator = koffi.struct({ data: "void *", rem: "int", index: "int" });
  return {
    connect: xcb.func("void *xcb_connect(const char *display, _Out_ int *screen)"),
    disconnect: xcb.func("void xcb_disconnect(void *connection)"),
    connectionError: xcb.func("int xcb_connection_has_error(void *connection)"),
    setup: xcb.func("void *xcb_get_setup(void *connection)"),
    roots: xcb.func("xcb_setup_roots_iterator", screenIterator, ["void *"]),
    nextScreen: xcb.func("xcb_screen_next", "void", [koffi.inout(koffi.pointer(screenIterator))]),
    version: xtest.func("xcb_test_get_version", cookie, ["void *", "uint8_t", "uint16_t"]),
    versionReply: xtest.func("xcb_test_get_version_reply", "void *", ["void *", cookie, "void **"]),
    input: xtest.func("xcb_test_fake_input_checked", cookie, [
      "void *",
      "uint8_t",
      "uint8_t",
      "uint32_t",
      "uint32_t",
      "int16_t",
      "int16_t",
      "uint8_t",
    ]),
    check: xcb.func("xcb_request_check", "void *", ["void *", cookie]),
    free: koffi.load(null).func("void free(void *allocation)"),
  };
}

let library: ReturnType<typeof loadXcb> | undefined;

export function openX11Input(area: ScreenArea): NativeInput {
  const xcb = (library ??= loadXcb());
  const screen = [0];
  let connection: bigint | null = xcb.connect(null, screen);
  if (!connection) throw new Error("Could not connect to the X11 display");
  let root: number;
  try {
    if (xcb.connectionError(connection)) throw new Error("Could not connect to the X11 display");
    const reply = xcb.versionReply(connection, xcb.version(connection, 2, 2), null);
    if (!reply) throw new Error("Desktop control requires the XTEST extension");
    xcb.free(reply);
    const screens = xcb.roots(xcb.setup(connection));
    if (screen[0] < 0 || screen[0] >= screens.rem) throw new Error("Unknown X11 screen");
    for (let i = 0; i < screen[0]; i++) xcb.nextScreen(screens);
    // The root window ID is the first uint32 in xcb_screen_t.
    root = koffi.decode(screens.data, "uint32_t");
  } catch (error) {
    xcb.disconnect(connection);
    throw error;
  }

  const scroll = [0, 0];
  function send(type: number, detail: number, x = 0, y = 0) {
    if (!connection) return;
    const cookie = xcb.input(connection, type, detail, 0, root, x, y, 0);
    const error = xcb.check(connection, cookie);
    if (error) {
      xcb.free(error);
      throw new Error("XTEST rejected desktop input");
    }
    if (xcb.connectionError(connection)) throw new Error("The X11 display disconnected");
  }

  return {
    move(x, y) {
      const rootX = area.x + Math.round(x);
      const rootY = area.y + Math.round(y);
      if (rootX < -32768 || rootX > 32767 || rootY < -32768 || rootY > 32767) {
        throw new Error("Display exceeds the X11 coordinate range");
      }
      send(6, 0, rootX, rootY); // MotionNotify
    },
    button(button, down) {
      if (button >= 0 && button <= 2) send(down ? 4 : 5, button + 1);
    },
    key(code, down) {
      const evdev = evdevKey(code);
      if (evdev !== undefined && evdev + 8 <= 255) send(down ? 2 : 3, evdev + 8);
    },
    wheel(dx, dy) {
      for (const [axis, delta] of [dy, dx].entries()) {
        scroll[axis] += delta;
        while (Math.abs(scroll[axis]) >= 40) {
          const direction = Math.sign(scroll[axis]);
          const button = (axis === 0 ? 4 : 6) + Number(direction > 0);
          send(4, button);
          send(5, button);
          scroll[axis] -= direction * 40;
        }
      }
    },
    close() {
      if (connection) xcb.disconnect(connection);
      connection = null;
    },
  };
}
