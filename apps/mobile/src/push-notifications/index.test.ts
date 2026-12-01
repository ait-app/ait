import { describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { HubAccountConnection } from "@ait/client/internal/hub";
import {
  revokeAccountPushNotifications,
  revokePushNotifications,
  startAccountPushNotifications,
  startPushNotifications,
} from "./index";

describe("push notifications outside the native app", () => {
  it("never touches the daemon or account connection", async () => {
    const client = {
      registerPushToken: vi.fn(),
      unregisterPushToken: vi.fn(),
      subscribeConnectionStatus: vi.fn(),
    };
    const connection = { call: vi.fn(), subscribe: vi.fn(), snapshot: vi.fn() };

    const stop = startPushNotifications({
      client: client as unknown as DaemonClient,
      serverId: "s",
    });
    const stopAccount = startAccountPushNotifications({
      connection: connection as unknown as HubAccountConnection,
      key: "https://center",
    });
    stop();
    stopAccount();
    await expect(
      revokePushNotifications({ client: client as unknown as DaemonClient, serverId: "s" }),
    ).resolves.toBeUndefined();
    await expect(revokeAccountPushNotifications()).resolves.toBeUndefined();

    for (const fn of [...Object.values(client), ...Object.values(connection)]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
});
