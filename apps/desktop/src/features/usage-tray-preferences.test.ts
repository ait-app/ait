import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createQuotaPreferences } from "./usage-tray-preferences.js";

it("restores the last explicit filter across launches independently of the existing widget pin", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ait-quota-preferences-"));
  try {
    await writeFile(path.join(directory, "quota-pin.json"), JSON.stringify("widget-plan"));
    const preferences = createQuotaPreferences(directory);
    expect(preferences.read("device")).toBeNull();
    await Promise.all([preferences.write("device", "mac"), preferences.write("device", "linux")]);
    const reopened = createQuotaPreferences(directory);
    expect(reopened.read("device")).toBe("linux");
    expect(reopened.read("pin")).toBe("widget-plan");
    await reopened.write("device", null);
    expect(createQuotaPreferences(directory).read("device")).toBeNull();
    expect(reopened.read("pin")).toBe("widget-plan");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
