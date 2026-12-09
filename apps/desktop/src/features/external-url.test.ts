import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { openExternalUrl } from "./external-url";

const { openExternal } = vi.hoisted(() => ({ openExternal: vi.fn() }));

vi.mock("electron", () => ({ shell: { openExternal } }));

const sourceRoot = fileURLToPath(new URL("../", import.meta.url));

function listSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSources(file);
    const isSource = entry.name.endsWith(".ts") && !/\.(?:test|d)\.ts$/.test(entry.name);
    return isSource ? [file] : [];
  });
}

describe("main-process external URL opener", () => {
  beforeEach(() => {
    openExternal.mockReset();
    openExternal.mockResolvedValue(undefined);
  });

  it("passes an allowed URL to the system handler", async () => {
    await openExternalUrl("https://example.com/docs");

    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", " FILE:///etc/passwd"])(
    "keeps %j away from the system handler",
    async (url) => {
      await expect(openExternalUrl(url)).rejects.toThrow(
        "Only HTTP(S) and mailto URLs can open externally.",
      );

      expect(openExternal).not.toHaveBeenCalled();
    },
  );

  it("is the only main-process module that calls shell.openExternal", () => {
    const callers = listSources(sourceRoot)
      .filter((file) => /\bshell\s*\??\.\s*openExternal\b/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(sourceRoot, file).split(path.sep).join("/"));

    expect(callers).toEqual(["features/external-url.ts"]);
  });
});
