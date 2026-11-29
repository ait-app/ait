import { describe, expect, it } from "vitest";
import * as Notifications from "./expo-notifications";

// F-Droid builds ship without Google push services: this module stands in for expo-notifications.
describe("F-Droid notifications stand-in", () => {
  it("reports notifications as permanently denied, before and after asking", async () => {
    const denied = { canAskAgain: false, expires: "never", granted: false, status: "denied" };

    await expect(Notifications.getPermissionsAsync()).resolves.toEqual(denied);
    await expect(Notifications.requestPermissionsAsync()).resolves.toEqual(denied);
    expect(denied.status).toBe(Notifications.PermissionStatus.DENIED);
  });

  it("never produces a push token or a pending notification response", async () => {
    await expect(Notifications.getDevicePushTokenAsync()).resolves.toEqual({ data: "" });
    await expect(Notifications.getLastNotificationResponseAsync()).resolves.toBeNull();
  });

  it("accepts scheduling and channel setup without delivering anything", async () => {
    await expect(Notifications.scheduleNotificationAsync()).resolves.toBe("");
    await expect(Notifications.setNotificationChannelAsync()).resolves.toBeNull();
    expect(Notifications.setNotificationHandler()).toBeUndefined();
  });

  it("hands out removable subscriptions like the real module", () => {
    for (const subscribe of [
      Notifications.addPushTokenListener,
      Notifications.addNotificationResponseReceivedListener,
    ]) {
      const subscription = subscribe();
      expect(subscription.remove()).toBeUndefined();
    }
  });

  it("keeps the constants callers compare against", () => {
    expect(Notifications.PermissionStatus).toEqual({
      DENIED: "denied",
      GRANTED: "granted",
      UNDETERMINED: "undetermined",
    });
    expect(Notifications.AndroidImportance.DEFAULT).toBe(3);
    expect(Notifications.IosAuthorizationStatus).toEqual({ PROVISIONAL: 3, EPHEMERAL: 4 });
  });
});
