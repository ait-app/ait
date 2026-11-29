import { afterEach, describe, expect, it, vi } from "vitest";
import { invokeDesktopCommand } from "./invoke";

afterEach(() => vi.unstubAllGlobals());

describe("invokeDesktopCommand", () => {
  it("sends the command and arguments to the main process and returns its result", async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("window", { paseoDesktop: { invoke } });

    await expect(invokeDesktopCommand("read_file_base64", { path: "/a" })).resolves.toEqual({
      ok: true,
    });
    expect(invoke).toHaveBeenCalledWith("read_file_base64", { path: "/a" });
  });

  it("rejects outside the desktop app", async () => {
    vi.stubGlobal("window", {});

    await expect(invokeDesktopCommand("read_file_base64")).rejects.toThrow(
      "Desktop invoke() is unavailable in this environment.",
    );
  });
});
