import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DesktopEntry } from "./entry";
import { DesktopScreen } from "./screen";
import type { DesktopViewerProps } from "./session";

const state = vi.hoisted(() => ({
  push: vi.fn(),
  connected: true,
  supported: true,
  experimentalFeatures: false,
  client: null as DesktopViewerProps["client"] | null,
}));
vi.mock("@/hooks/use-settings", () => ({ useAppSettings: () => ({ settings: state }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host", label: "Workstation" }],
  useHostRuntimeIsConnected: () => state.connected,
  useHostRuntimeClient: () => state.client,
  isSharedResourceHost: () => false,
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => state.supported }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: () => null,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
}));
vi.mock("@/components/ui/dropdown-trigger", () => ({ DropdownTrigger: () => null }));
vi.mock("@/components/ui/form-field", () => ({ FormTextInput: () => null }));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));

it("opens the selected host by stable ID and explains offline or incompatible hosts", async () => {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (label: string) => {
    flushSync(() =>
      root.render(<DesktopEntry host={{ serverId: "work/alpha", label }} onOpen={state.push} />),
    );
    return container.querySelector<HTMLElement>('[data-testid="open-host-desktop"]')!;
  };
  try {
    await i18n.changeLanguage("en");
    state.experimentalFeatures = false;
    expect(show("Workstation")).toBeNull();
    state.experimentalFeatures = true;
    state.connected = false;
    show("Workstation").click();
    expect(container.textContent).toContain("Host is offline");
    state.connected = true;
    state.supported = false;
    show("Workstation").click();
    expect(container.textContent).toContain("Start an updated Ait Desktop");
    expect(state.push).not.toHaveBeenCalled();
    state.supported = true;
    show("Renamed computer").click();
    expect(container.textContent).toContain("Renamed computer");
    expect(state.push).toHaveBeenCalledWith("/h/work%2Falpha/desktop");
  } finally {
    root.unmount();
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["credentials", "approval", "declined"] as const)(
  "handles %s while opening the selected host",
  async (phase) => {
    vi.stubGlobal("React", React);
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    const query = new QueryClient();
    const config = { requestId: "config", available: true, control: false, iceServers: [] };
    let finish!: (result: typeof config) => void;
    const client = {
      getDesktopConfig: vi
        .fn()
        .mockResolvedValueOnce(config)
        .mockImplementation(() =>
          phase !== "credentials"
            ? Promise.resolve(config)
            : new Promise((resolve) => {
                finish = resolve;
              }),
        ),
      closeDesktopSession: vi.fn().mockResolvedValue({}),
      requestDesktopSession: vi.fn().mockImplementation(() => new Promise(() => {})),
    };
    if (phase === "declined") {
      client.requestDesktopSession.mockRejectedValue(
        Object.assign(new Error("host denied"), { code: "desktop_denied" }),
      );
    }
    let mounted = true;
    try {
      await i18n.changeLanguage("en");
      state.client = client;
      const renderScreen = () =>
        flushSync(() =>
          root.render(
            <QueryClientProvider client={query}>
              <DesktopScreen serverId="host" />
            </QueryClientProvider>,
          ),
        );
      state.experimentalFeatures = false;
      renderScreen();
      expect(node.textContent).toContain(i18n.t("remoteDesktop.disabled"));
      expect(client.getDesktopConfig).not.toHaveBeenCalled();
      state.experimentalFeatures = true;
      renderScreen();
      await vi.waitFor(() => expect(node.textContent).toContain(i18n.t("remoteDesktop.consent")));
      expect(node.textContent).not.toContain("Request control");
      const watch = Array.from(node.querySelectorAll<HTMLElement>('[role="button"],button')).find(
        (button) => button.textContent === "View screen",
      );
      expect(watch).toBeDefined();
      watch!.click();
      await vi.waitFor(() => expect(client.getDesktopConfig).toHaveBeenCalledTimes(2));
      if (phase === "declined") {
        await i18n.changeLanguage("zh-CN");
        await vi.waitFor(() =>
          expect(node.querySelector('[role="alert"]')?.textContent).toBe("主机拒绝了这次请求。"),
        );
        expect(node.textContent).toContain("查看屏幕");
        return;
      }
      if (phase === "approval") {
        await vi.waitFor(() => expect(client.requestDesktopSession).toHaveBeenCalledOnce());
        const id = client.requestDesktopSession.mock.calls[0][2];
        await vi.waitFor(() =>
          expect(node.textContent).toContain(
            i18n.t("remoteDesktop.approval", { code: id.slice(0, 8) }),
          ),
        );
        state.experimentalFeatures = false;
        renderScreen();
        expect(client.closeDesktopSession).toHaveBeenCalledWith(id);
        expect(node.textContent).toContain(i18n.t("remoteDesktop.disabled"));
        return;
      }
      const cache = query.getQueryCache();
      const credentials = cache.find({ queryKey: ["remote-desktop-config", "host"] });
      expect(credentials?.state.fetchStatus).toBe("fetching");
      const removed = new Promise<void>((resolve) => {
        const unsubscribe = cache.subscribe((event) => {
          if (event.type === "removed" && event.query === credentials) {
            unsubscribe();
            resolve();
          }
        });
      });
      const createOffer = vi.spyOn(RTCPeerConnection.prototype, "createOffer");
      try {
        flushSync(() => root.unmount());
        mounted = false;
        finish(config);
        await removed;
        expect(createOffer).not.toHaveBeenCalled();
        expect(client.requestDesktopSession).not.toHaveBeenCalled();
      } finally {
        createOffer.mockRestore();
      }
    } finally {
      if (mounted) root.unmount();
      node.remove();
      query.clear();
      vi.unstubAllGlobals();
    }
  },
);
