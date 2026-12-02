import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

// Each offer has its own monitor. A lock or loss of monitoring ends the offer permanently.
export function watchLinuxSession(binary: string, onReady: () => void, onRevoked: () => void) {
  const child = spawn(binary, ["--desktop-lock-monitor"], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      DBUS_SYSTEM_BUS_ADDRESS: process.env.DBUS_SYSTEM_BUS_ADDRESS,
      XDG_SESSION_ID: process.env.XDG_SESSION_ID,
    },
  });
  const lines = createInterface({ input: child.stdout });
  let ready = false;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
  function revoke() {
    if (stopped) return;
    stop();
    onRevoked();
  }
  child.once("error", revoke);
  child.once("exit", revoke);
  child.stdout.once("end", revoke);
  child.stdin.on("error", revoke);
  lines.on("line", (line) => {
    if (stopped) return;
    if (ready || line !== "ready") {
      revoke();
      return;
    }
    ready = true;
    onReady();
  });
  return stop;
}
