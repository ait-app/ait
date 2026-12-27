import { describe, expect, it } from "vitest";

import { resolveTerminalRestoreOptions } from "./terminal-restore-options";

describe("terminal restore options", () => {
  it("requests visible snapshot restore with bounded scrollback", () => {
    expect(
      resolveTerminalRestoreOptions({
        canClaimSize: true,
        size: { rows: 24, cols: 80 },
      }),
    ).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: 200,
      size: { rows: 24, cols: 80 },
    });
  });

  it("omits size until the terminal has been measured", () => {
    expect(
      resolveTerminalRestoreOptions({
        canClaimSize: true,
        size: null,
      }),
    ).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: 200,
    });
  });

  it("does not let a background attach resize the PTY", () => {
    expect(
      resolveTerminalRestoreOptions({
        canClaimSize: false,
        size: { rows: 24, cols: 80 },
      }),
    ).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: 200,
    });
  });
});
