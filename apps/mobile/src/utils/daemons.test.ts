import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { formatConnectionStatus } from "./daemons";

const STATUSES: HostRuntimeConnectionStatus[] = [
  "online",
  "connecting",
  "offline",
  "error",
  "idle",
];

describe("formatConnectionStatus", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("keeps the English labels", () => {
    expect(STATUSES.map(formatConnectionStatus)).toEqual([
      "Online",
      "Connecting",
      "Offline",
      "Error",
      "Idle",
    ]);
  });

  it("words every status in the active language", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(STATUSES.map(formatConnectionStatus)).toEqual([
      "在线",
      "正在连接",
      "离线",
      "错误",
      "空闲",
    ]);
  });
});
