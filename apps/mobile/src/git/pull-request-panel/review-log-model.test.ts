import { describe, expect, it } from "vitest";
import { parseLog } from "./review-log-model";

describe("Actions log", () => {
  it.each([
    ["expo-router/assets/error.d1ea1496.png", "plain"],
    ["error.png", "plain"],
    ["0 failed, 0 warnings", "plain"],
    ["##[group]Run docker build", "group"],
    ["##[endgroup]", "group"],
    ["[command]/usr/bin/git status", "command"],
    ["(node:43) [DEP0040] DeprecationWarning: punycode", "warning"],
    ["##[warning]old dependency", "warning"],
    ["\u001b[31merror[E0382]: moved value\u001b[0m", "error"],
    ["##[error]Process completed with exit code 1.", "error"],
    ["Tests: 10 failed", "error"],
    ["thread 'main' panicked at src/main.rs:19", "error"],
  ])("parses %s as %s", (text, kind) => {
    expect(parseLog("2026-12-21T03:13:49.12345Z " + text + "\r\n")).toEqual([
      expect.objectContaining({ number: 1, time: "03:13:49", kind }),
    ]);
  });
});
