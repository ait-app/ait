import { spawn } from "node:child_process";

export interface ScreenArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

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

export function startInputWorker(binary: string, area: ScreenArea, failed: () => void) {
  const child = spawn(
    binary,
    ["--desktop-input", ...[area.x, area.y, area.width, area.height].map(String)],
    {
      stdio: ["pipe", "pipe", "ignore"],
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => key !== "AIT_DESKTOP_TURN_SECRET" && key !== "AIT_SERVER_TOKEN",
        ),
      ),
    },
  );
  let stopped = false;
  let ready = false;
  let response = "";
  function stop() {
    if (stopped) return;
    stopped = true;
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const kill = setTimeout(() => child.kill("SIGKILL"), 1_000);
      kill.unref();
      child.once("exit", () => clearTimeout(kill));
    }
  }
  const started = new Promise<void>((resolve, reject) => {
    function fail() {
      if (!stopped) failed();
      reject(new Error("Desktop input access is unavailable"));
    }
    child.once("error", fail);
    child.once("exit", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      if (ready || stopped) return;
      response += chunk.toString("utf8");
      if (response.length > 1024) {
        fail();
        return;
      }
      const end = response.indexOf("\n");
      if (end < 0) return;
      try {
        if (JSON.parse(response.slice(0, end)).ready !== true) {
          fail();
          return;
        }
        ready = true;
        resolve();
      } catch {
        fail();
      }
    });
  });
  function write(event: unknown) {
    if (!ready || stopped) return;
    if (
      typeof event !== "string" ||
      event.length > 256 ||
      /[\r\n]/.test(event) ||
      child.stdin.writableNeedDrain
    ) {
      failed();
      return;
    }
    child.stdin.write(event + "\n");
  }
  return { started, write, stop };
}
