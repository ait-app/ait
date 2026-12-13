import type { ShareListResponse } from "@ait/protocol/messages";
import type { TFunction } from "i18next";

type List = ShareListResponse["payload"];
export type SeenDevice = NonNullable<List["recentDevices"]>[number];

export function devicesForShare(
  data: Pick<List, "timelineVisits" | "recentDevices">,
  shareId?: string | null,
) {
  const devices = new Map<string, SeenDevice>();
  function remember(device: SeenDevice) {
    if (!shareId || device.shareId !== shareId) return;
    const previous = devices.get(device.deviceId);
    if (!previous || Date.parse(device.lastSeenAt) > Date.parse(previous.lastSeenAt)) {
      devices.set(device.deviceId, device);
    }
  }
  for (const device of data.recentDevices ?? []) remember(device);
  for (const visit of data.timelineVisits ?? []) {
    if (visit.deviceId)
      remember({ ...visit, deviceId: visit.deviceId, lastSeenAt: visit.openedAt });
  }
  return [...devices.values()].sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
}

export function deviceRestriction(t: TFunction, device?: SeenDevice) {
  if (!device?.deviceName) return t("sharing.specificDevice");
  return device.displayName
    ? t("sharing.onlyNamedDevice", { name: device.displayName, device: device.deviceName })
    : t("sharing.onlyDevice", { device: device.deviceName });
}
