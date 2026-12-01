/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Platform } from "react-native";
import { WelcomeScreen } from "./welcome-screen";

const mocks = vi.hoisted(() => ({
  command: vi.fn(async () => ({})),
  openExternalUrl: vi.fn(async () => {}),
  push: vi.fn(),
  replace: vi.fn(),
  desktop: false,
  online: false,
  accountStatus: "logged_out",
  dismiss: () => {},
  runtime: { subscribeAll: () => () => {}, getSnapshot: () => ({ lastOnlineAt: "2026-10-03" }) },
}));
vi.mock("react-native", async (original) => {
  const actual = await original<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "android" } };
});
vi.mock("@/desktop/host", () => ({
  isElectronRuntime: () => mocks.desktop,
  getDesktopHost: () => (mocks.desktop ? { invoke: vi.fn() } : undefined),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => (mocks.online ? [{ serverId: "server" }] : []),
  getHostRuntimeStore: () => mocks.runtime,
  isHostRuntimeConnected: () => mocks.online,
}));
vi.mock("@/runtime/account-state", async (original) => ({
  ...(await original<typeof import("@/runtime/account-state")>()),
  useAccountState: () => ({
    status: mocks.accountStatus,
    hosts: [{ host_id: "host", server_id: "server", name: "My computer", platform: "linux" }],
    center: "https://aitapp.cn/api",
    error: null,
  }),
  accountCommand: mocks.command,
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "0.0.14" }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock("@/desktop/updates/desktop-updates", () => ({
  formatVersionWithPrefix: (version: string) => `v${version}`,
}));
vi.mock("./icons/ait-logo", () => ({ AitLogo: () => <div>Ait</div> }));
interface HostModalProps {
  visible: boolean;
  onClose: () => void;
  onSaved: (saved: { profile: { serverId: string }; serverId: string }) => void;
}
function hostModal(testID: string) {
  return ({ visible, onClose, onSaved }: HostModalProps) =>
    visible ? (
      <div data-testid={testID}>
        <button
          type="button"
          data-testid={`${testID}-save`}
          onClick={() => onSaved({ profile: { serverId: "saved" }, serverId: "saved" })}
        />
        <button type="button" data-testid={`${testID}-close`} onClick={onClose} />
      </div>
    ) : null;
}
vi.mock("./add-host-modal", () => ({ AddHostModal: hostModal("direct-form") }));
vi.mock("./add-remote-ssh-host-modal", () => ({
  AddRemoteSshHostModal: hostModal("remote-ssh-form"),
}));
vi.mock("./adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    onDismiss,
  }: {
    visible: boolean;
    children: React.ReactNode;
    onDismiss: () => void;
  }) => {
    mocks.dismiss = onDismiss;
    return visible ? <div>{children}</div> : null;
  },
}));

beforeEach(() => {
  Platform.OS = "android";
  mocks.desktop = false;
  mocks.online = false;
  mocks.accountStatus = "logged_out";
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("welcome account entry", () => {
  it("offers only online service in the website client", () => {
    Platform.OS = "web";
    vi.stubEnv("EXPO_PUBLIC_AIT_CONSOLE", "1");
    const view = render(<WelcomeScreen />);
    expect(view.queryByTestId("welcome-direct-connection")).toBeNull();
    expect(view.queryByTestId("welcome-remote-ssh")).toBeNull();
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    expect(view.getByTestId("account-host-panel")).toBeTruthy();
  });
  it("opens the signed-in page after the login sheet is dismissed", async () => {
    mocks.command.mockResolvedValueOnce({ status: "connecting" });
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    mocks.online = true;
    view.rerender(<WelcomeScreen />);
    expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("account-unified-login"));
    await waitFor(() => expect(view.queryByTestId("account-host-panel")).toBeNull());
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    act(() => mocks.dismiss());
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/signed-in");
    act(() => mocks.dismiss());
    view.rerender(<WelcomeScreen />);
    expect(mocks.replace).toHaveBeenCalledTimes(1);
  });

  it("opens the signed-in page when no account host is online", async () => {
    mocks.command.mockResolvedValueOnce({ status: "connecting" });
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    fireEvent.click(view.getByTestId("account-unified-login"));
    await waitFor(() => expect(view.queryByTestId("account-host-panel")).toBeNull());
    act(() => mocks.dismiss());
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/signed-in");
  });

  it("stays on the welcome page when the login sheet is cancelled", () => {
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    act(() => mocks.dismiss());
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(view.getByTestId("welcome-screen")).toBeTruthy();
  });

  it("opens the signed-in page when sign-in finishes after the sheet was closed", async () => {
    let finish: (value: { status: string }) => void = () => {};
    mocks.command.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    fireEvent.click(view.getByTestId("account-unified-login"));
    await waitFor(() => expect(mocks.command).toHaveBeenCalled());
    const dismissWhileSigningIn = mocks.dismiss;
    act(() => dismissWhileSigningIn());
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () => finish({ status: "connecting" }));
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith("/signed-in");
  });

  it("stays on the welcome page when sign-in does not complete", async () => {
    mocks.command.mockResolvedValueOnce({ status: "logged_out" });
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    fireEvent.click(view.getByTestId("account-unified-login"));
    await waitFor(() => expect(mocks.command).toHaveBeenCalled());
    act(() => mocks.dismiss());
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each(["android", "ios"] as const)(
    "lets a %s user with no hosts start browser login",
    async (platform) => {
      Platform.OS = platform;
      const view = render(<WelcomeScreen />);
      expect(view.queryByTestId("account-email")).toBeNull();
      const account = view.getByTestId("welcome-account-relay");
      const direct = view.getByTestId("welcome-direct-connection");
      expect(
        direct.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(account.textContent).toBe("onlineService.title");
      fireEvent.click(account);
      expect(view.getByTestId("account-host-panel")).toBeTruthy();
      expect(view.queryByTestId("account-email")).toBeNull();
      expect(view.queryByTestId("account-password")).toBeNull();
      expect(view.queryByTestId("account-legacy-login")).toBeNull();
      fireEvent.click(view.getByTestId("account-unified-login"));
      await waitFor(() => expect(mocks.command).toHaveBeenCalledWith("account_login_hosted"));
      expect(mocks.push).not.toHaveBeenCalled();
    },
  );

  it("keeps the direct connection entry usable", () => {
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-direct-connection"));
    expect(view.getByTestId("direct-form")).toBeTruthy();
    expect(view.queryByTestId("account-host-panel")).toBeNull();
  });

  it.each(["web"] as const)("does not advertise account relay on unsupported %s", (platform) => {
    Platform.OS = platform;
    const view = render(<WelcomeScreen />);
    expect(view.queryByTestId("welcome-account-relay")).toBeNull();
    expect(view.getByTestId("welcome-direct-connection")).toBeTruthy();
  });

  it("also starts browser login from the account entry in Electron", async () => {
    Platform.OS = "web";
    mocks.desktop = true;
    const view = render(<WelcomeScreen />);
    expect(view.getByTestId("welcome-account-relay")).toBeTruthy();
    expect(view.getByTestId("welcome-remote-ssh")).toBeTruthy();
    expect(
      view
        .getAllByRole("button")
        .slice(0, 3)
        .map((button) => button.getAttribute("data-testid")),
    ).toEqual(["welcome-direct-connection", "welcome-account-relay", "welcome-remote-ssh"]);
    fireEvent.click(view.getByTestId("welcome-account-relay"));
    expect(view.queryByTestId("account-email")).toBeNull();
    expect(view.queryByTestId("account-password")).toBeNull();
    expect(view.queryByTestId("account-legacy-login")).toBeNull();
    fireEvent.click(view.getByTestId("account-unified-login"));
    await waitFor(() =>
      expect(mocks.command).toHaveBeenCalledExactlyOnceWith("account_login_hosted"),
    );
  });
});

describe("welcome navigation", () => {
  it("moves on to the project picker once a saved host is online", async () => {
    mocks.online = true;
    render(<WelcomeScreen />);

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledOnce());
    expect(mocks.replace.mock.calls[0]?.[0]).not.toBe("/settings");
  });

  it("finishes onboarding when a direct host is saved, telling the caller", () => {
    const onHostAdded = vi.fn();
    const view = render(<WelcomeScreen onHostAdded={onHostAdded} />);
    fireEvent.click(view.getByTestId("welcome-direct-connection"));

    fireEvent.click(view.getByTestId("direct-form-save"));
    fireEvent.click(view.getByTestId("direct-form-save"));

    expect(onHostAdded).toHaveBeenCalledWith({ serverId: "saved" });
    expect(mocks.replace).toHaveBeenCalledOnce();
  });

  it("closes the direct connection form without leaving the page", () => {
    const view = render(<WelcomeScreen />);
    fireEvent.click(view.getByTestId("welcome-direct-connection"));

    fireEvent.click(view.getByTestId("direct-form-close"));

    expect(view.queryByTestId("direct-form")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("opens and closes the remote SSH form in Electron", () => {
    Platform.OS = "web";
    mocks.desktop = true;
    const view = render(<WelcomeScreen />);

    fireEvent.click(view.getByTestId("welcome-remote-ssh"));
    expect(view.getByTestId("remote-ssh-form")).toBeTruthy();
    fireEvent.click(view.getByTestId("remote-ssh-form-close"));
    expect(view.queryByTestId("remote-ssh-form")).toBeNull();
  });

  it("opens settings", () => {
    const view = render(<WelcomeScreen />);

    fireEvent.click(view.getByTestId("welcome-open-settings"));

    expect(mocks.push).toHaveBeenCalledExactlyOnceWith("/settings");
  });

  it("links to the project on GitHub from the native app", () => {
    const view = render(<WelcomeScreen />);

    fireEvent.click(view.getByText("Ait on GitHub"));

    expect(mocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith("https://github.com/ait-app/ait");
  });
});
