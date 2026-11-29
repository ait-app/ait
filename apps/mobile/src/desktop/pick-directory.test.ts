import { describe, expect, it } from "vitest";
import type { DesktopDialogBridge, DesktopDialogOpenOptions } from "./host";
import { pickDirectory } from "./pick-directory";

describe("pickDirectory", () => {
  it("opens a single-directory picker and returns the selection", async () => {
    const recordedOptions: DesktopDialogOpenOptions[] = [];
    const dialog: DesktopDialogBridge = {
      open: async (options) => {
        if (options) {
          recordedOptions.push(options);
        }
        return "/repo/project";
      },
    };

    await expect(pickDirectory(dialog)).resolves.toBe("/repo/project");
    expect(recordedOptions).toEqual([
      {
        directory: true,
        multiple: false,
        createDirectory: true,
      },
    ]);
  });

  it("returns null when the picker is cancelled", async () => {
    const dialog: DesktopDialogBridge = {
      open: async () => null,
    };

    await expect(pickDirectory(dialog)).resolves.toBeNull();
  });

  it("fails when the desktop dialog bridge cannot open a picker", async () => {
    await expect(pickDirectory({})).rejects.toThrow(
      "Desktop dialog open() is unavailable in this environment.",
    );
    await expect(pickDirectory(null)).rejects.toThrow(
      "Desktop dialog open() is unavailable in this environment.",
    );
  });

  it("rejects a multi-selection it did not ask for", async () => {
    const dialog: DesktopDialogBridge = { open: async () => ["/repo/a", "/repo/b"] };

    await expect(pickDirectory(dialog)).rejects.toThrow("Unexpected directory picker response.");
  });
});
