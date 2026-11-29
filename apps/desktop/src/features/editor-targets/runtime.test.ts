import type { SpawnOptions } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

import { createEditorTargetRuntime } from "./runtime.js";

interface SpawnRecord {
  command: string;
  args: string[];
  options: SpawnOptions;
  unrefed: boolean;
}

describe("editor target runtime", () => {
  it("resolves command aliases and safely launches Windows command scripts", async () => {
    const records: SpawnRecord[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: {
        PATH: "C:/Program Files/Editors & Tools/bin",
        ELECTRON_RUN_AS_NODE: "1",
      },
      pathExists: (targetPath) => targetPath === "C:/Program Files/Editors & Tools/bin/code.cmd",
      spawn: (command, args, options) => {
        const record = { command, args, options, unrefed: false };
        records.push(record);
        const child = {
          once(event: "error" | "spawn", handler: (error?: Error) => void) {
            if (event === "spawn") queueMicrotask(() => handler());
            return child;
          },
          unref() {
            record.unrefed = true;
          },
        };
        return child;
      },
    });

    const command = runtime.resolveCommand(["missing", "code"]);
    if (!command) throw new Error("Expected the editor command to resolve");
    await runtime.spawnDetached({
      command,
      args: ["C:/repo & workspace", "C:/repo/src/file & calculator.ts"],
    });

    expect(records).toEqual([
      {
        command: "C:/Program^ Files/Editors^ ^&^ Tools/bin/code.cmd",
        args: ['^"C:/repo^ ^&^ workspace^"', '^"C:/repo/src/file^ ^&^ calculator.ts^"'],
        options: {
          detached: true,
          env: { PATH: "C:/Program Files/Editors & Tools/bin" },
          shell: true,
          stdio: "ignore",
        },
        unrefed: true,
      },
    ]);
  });
  it("keeps cmd.exe expansion literal and refuses values it cannot quote", async () => {
    const records: SpawnRecord[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: {},
      spawn: (command, args, options) => {
        records.push({ command, args, options, unrefed: false });
        const child = {
          once(event: "error" | "spawn", handler: (error?: Error) => void) {
            if (event === "spawn") queueMicrotask(() => handler());
            return child;
          },
          unref() {},
        };
        return child;
      },
    });

    await runtime.spawnDetached({
      command: "C:/Editor/bin/code.cmd",
      args: ["C:/repo/%PATH%!x!", "C:\\repo\\"],
    });
    expect(records.map(({ command, args }) => ({ command, args }))).toEqual([
      {
        command: "C:/Editor/bin/code.cmd",
        args: ['^"C:/repo/^%PATH^%^!x^!^"', '^"C:\\repo\\\\^"'],
      },
    ]);

    for (const value of ['C:/repo" & calc & "', "C:/repo\r\ncalc", "C:/repo\0"]) {
      await expect(
        runtime.spawnDetached({ command: "C:/Editor/bin/code.cmd", args: [value] }),
      ).rejects.toThrow("cannot contain quotes or line breaks");
    }
    expect(records).toHaveLength(1);
  });
});
