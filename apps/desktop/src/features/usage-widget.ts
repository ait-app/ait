import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { release } from "node:os";
import path from "node:path";
import type { QuotaSnapshot } from "./usage-tray-model.js";

export function createUsageWidgetWriter(resourcesPath: string, onError: (error: unknown) => void) {
  const executable = path.join(resourcesPath, "..", "MacOS", "ait-widget-bridge");
  let pending: QuotaSnapshot | null = null;
  let writing = false;
  let warned = false;
  let available = false;
  try {
    const config = JSON.parse(
      readFileSync(path.join(resourcesPath, "quota-widget", "config.json"), "utf8"),
    ) as { signed?: boolean };
    available =
      config.signed === true && existsSync(executable) && Number.parseInt(release(), 10) >= 23;
  } catch {}
  const write = async () => {
    if (writing || !available) return;
    writing = true;
    try {
      while (pending) {
        const snapshot = pending;
        pending = null;
        await new Promise<void>((resolve, reject) => {
          const child = spawn(executable, [], {
            stdio: ["pipe", "ignore", "pipe"],
            timeout: 10_000,
          });
          child.stderr.resume();
          child.once("error", reject);
          child.once("close", (code) =>
            code === 0
              ? resolve()
              : reject(
                  new Error(
                    "Widget snapshot bridge failed. Check app signing and App Group entitlements.",
                  ),
                ),
          );
          child.stdin.on("error", reject);
          child.stdin.end(JSON.stringify(snapshot));
        });
      }
    } catch (error) {
      if (!warned) onError(error);
      warned = true;
    } finally {
      writing = false;
    }
  };
  return {
    available,
    publish(snapshot: QuotaSnapshot) {
      pending = snapshot;
      void write();
    },
  };
}
