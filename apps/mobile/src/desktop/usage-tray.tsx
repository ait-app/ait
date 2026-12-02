import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopHost } from "@/desktop/host";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useUsageHosts } from "@/usage/queries";
import { createUsageTrayCollector } from "./usage-tray-model";

export function UsageTrayPublisher() {
  const hosts = useUsageHosts();
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const collector = useRef<ReturnType<typeof createUsageTrayCollector> | null>(null);
  useEffect(() => {
    const desktop = getDesktopHost();
    if (desktop?.platform === "darwin") void desktop.usageTray?.publish({ locale }).catch(() => {});
  }, [locale]);
  useEffect(() => {
    const desktop = getDesktopHost();
    const bridge = desktop?.usageTray;
    if (desktop?.platform !== "darwin" || !bridge) return;
    const owner = createUsageTrayCollector({
      isPublisher: bridge.isPublisher,
      read: async (serverId, forceRefresh) => {
        const client = getHostRuntimeStore().getClient(serverId);
        if (!client) throw new Error("Host disconnected");
        return client.listProviderUsage({ forceRefresh });
      },
      publish: (readings) =>
        bridge.publish({ hosts: readings, locale: i18n.resolvedLanguage ?? i18n.language }),
      onPublishError: () => console.warn("[usage-tray] Could not publish quota readings"),
    });
    collector.current = owner;
    const timer = setInterval(() => owner.refresh(), 60_000);
    const subscription = Promise.resolve(
      desktop.events?.on?.("usage-tray-refresh", () => owner.refresh(true)),
    ).catch(() => undefined);
    return () => {
      owner.dispose();
      collector.current = null;
      clearInterval(timer);
      void subscription.then((unsubscribe) => unsubscribe?.());
    };
  }, [i18n]);
  useEffect(() => {
    collector.current?.setHosts(hosts);
  }, [hosts, i18n]);
  return null;
}
