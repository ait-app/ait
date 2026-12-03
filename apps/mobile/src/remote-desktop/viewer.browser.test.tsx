import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DesktopEntry } from "./entry";
import { DesktopScreen } from "./screen";
const state = vi.hoisted(() => ({
  push: vi.fn(),
  experimentalFeatures: false,
  electron: false,
  account: { status: "online", center: "center", accountId: "same-account" },
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("@/hooks/use-settings", () => ({ useAppSettings: () => ({ settings: state }) }));
vi.mock("@/constants/platform", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getIsElectron: () => state.electron,
}));
vi.mock("@/runtime/account-state", () => ({
  useAccountState: (select?: (account: typeof state.account) => unknown) =>
    select ? select(state.account) : state.account,
}));
vi.mock("@/desktop/electron/invoke", () => ({ invokeDesktopCommand: state.invoke }));
vi.mock("@/desktop/electron/events", () => ({ listenToDesktopEvent: state.listen }));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: () => null,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
}));
vi.mock("@/components/ui/dropdown-trigger", () => ({ DropdownTrigger: () => null }));
vi.mock("@/components/ui/form-field", () => ({ FormTextInput: () => null }));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));

it("discovers other account desktops only in signed-in Electron and refreshes their presence", async () => {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const query = new QueryClient();
  state.invoke
    .mockReset()
    .mockResolvedValueOnce({ devices: [{ nodeId: "desk/a", displayName: "Studio" }] })
    .mockResolvedValue({ devices: [] });
  const render = () =>
    flushSync(() =>
      root.render(
        <QueryClientProvider client={query}>
          <DesktopEntry />
        </QueryClientProvider>,
      ),
    );
  try {
    await i18n.changeLanguage("en");
    state.experimentalFeatures = true;
    state.electron = false;
    state.account.status = "online";
    render();
    expect(container.textContent).toBe("");
    state.electron = true;
    state.account.status = "logged_out";
    render();
    expect(container.textContent).toBe("");
    state.experimentalFeatures = false;
    state.account.status = "online";
    render();
    expect(state.invoke).not.toHaveBeenCalled();
    state.experimentalFeatures = true;
    render();
    await vi.waitFor(() => expect(container.textContent).toContain("Studio"));
    expect(state.invoke).toHaveBeenCalledWith("account_desktop_list");
    const button = (label: string) =>
      Array.from(container.querySelectorAll<HTMLElement>('[role="button"],button')).find(
        (b) => b.textContent === label,
      )!;
    button("Open desktop").click();
    expect(state.push).toHaveBeenCalledWith("/desktop/desk%2Fa");
    button("Refresh").click();
    await vi.waitFor(() => expect(container.textContent).toContain("No other desktops"));
    expect(container.textContent).not.toContain("Studio");
  } finally {
    root.unmount();
    query.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
it("rejects direct routes outside signed-in Desktop and requires an online device from that account", async () => {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const query = new QueryClient();
  const render = () =>
    flushSync(() =>
      root.render(
        <QueryClientProvider client={query}>
          <DesktopScreen nodeId="daemon-or-other-account" />
        </QueryClientProvider>,
      ),
    );
  state.invoke
    .mockReset()
    .mockResolvedValue({ devices: [{ nodeId: "actual-desktop", displayName: "Studio" }] });
  try {
    await i18n.changeLanguage("en");
    state.experimentalFeatures = true;
    state.electron = false;
    state.account.status = "online";
    render();
    expect(container.textContent).toContain(i18n.t("remoteDesktop.desktopRequired"));
    state.electron = true;
    state.account.status = "logged_out";
    render();
    expect(container.textContent).toContain(i18n.t("remoteDesktop.restricted"));
    expect(state.invoke).not.toHaveBeenCalled();
    state.account.status = "online";
    render();
    await vi.waitFor(() =>
      expect(container.textContent).toContain(i18n.t("remoteDesktop.unavailable")),
    );
    expect(state.invoke.mock.calls).toEqual([["account_desktop_list"]]);
  } finally {
    root.unmount();
    query.clear();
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
    const config = { iceServers: [] };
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
        new Error("Error invoking remote method 'ait:invoke': Error: desktop_denied"),
      );
    }
    let mounted = true;
    try {
      await i18n.changeLanguage("en");
      state.electron = true;
      state.account.status = "online";
      state.listen.mockReset().mockResolvedValue(() => {});
      state.invoke
        .mockReset()
        .mockImplementation((command: string, args?: Record<string, string>) => {
          switch (command) {
            case "account_desktop_list":
              return Promise.resolve({ devices: [{ nodeId: "host", displayName: "Studio" }] });
            case "account_desktop_ice":
              expect(args).toEqual({ nodeId: "host" });
              return client.getDesktopConfig();
            case "account_desktop_close":
              return client.closeDesktopSession(args!.sessionId);
            case "account_desktop_offer":
              expect(args?.nodeId).toBe("host");
              return client.requestDesktopSession(args!.offer, args!.control, args!.sessionId);
            default:
              throw Error("Unexpected IPC");
          }
        });
      const renderScreen = () =>
        flushSync(() =>
          root.render(
            <QueryClientProvider client={query}>
              <DesktopScreen nodeId="host" />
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
        state.account.status = "logged_out";
        renderScreen();
        expect(client.closeDesktopSession).toHaveBeenCalledWith(id);
        expect(node.textContent).toContain(i18n.t("remoteDesktop.restricted"));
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
