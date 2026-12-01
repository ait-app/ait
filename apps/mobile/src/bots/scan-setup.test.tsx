// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelScanSetup, QqManualSetup, type ScanKind } from "./scan-setup";

const { botRequest, client, openExternalUrl } = vi.hoisted(() => ({
  botRequest: vi.fn(),
  client: { connected: true },
  openExternalUrl: vi.fn(async (_url: string) => {}),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (client.connected ? { botRequest } : null),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./styles", () => ({ botStyles: {} }));
vi.mock("./qr-code", () => ({
  QrCode: ({ value, testID }: { value: string; testID: string }) => (
    <div data-testid={testID}>{value}</div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: React.ReactNode }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    onChangeText,
    editable,
    accessibilityLabel,
  }: {
    initialValue: string;
    onChangeText: (text: string) => void;
    editable: boolean;
    accessibilityLabel: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      defaultValue={initialValue}
      disabled={!editable}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

type ScanStatus =
  | { state: "waiting" }
  | { state: "complete" }
  | { state: "failed"; reason: "expired" | "alreadyConnected" | "unavailable" };

let statuses: ScanStatus[] = [];

function respond(startResult: unknown = { scanId: "scan-1", url: "https://scan.test/1" }) {
  botRequest.mockImplementation(async (method: string) => {
    if (method.endsWith(".scan.start.request")) {
      if (startResult instanceof Error) throw startResult;
      return startResult;
    }
    if (method.endsWith(".scan.status.request")) return statuses.shift() ?? { state: "waiting" };
    if (method.endsWith(".scan.cancel.request")) return {};
    if (method === "bot.channel.qq.connect.request") return {};
    throw new Error(`unexpected ${method}`);
  });
}

function renderWithClient(node: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

function renderScan(
  kind: ScanKind,
  props: { active?: boolean; onDone?: () => void; onEnterManually?: () => void } = {},
) {
  const onDone = props.onDone ?? vi.fn();
  renderWithClient(
    <ChannelScanSetup
      kind={kind}
      serverId="server"
      workspaceId="workspace"
      active={props.active ?? true}
      onDone={onDone}
      onEnterManually={props.onEnterManually}
    />,
  );
  return { onDone };
}

beforeEach(() => {
  client.connected = true;
  statuses = [];
  respond();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ChannelScanSetup", () => {
  it("starts a Weixin scan, shows the QR code and opens the scan link", async () => {
    renderScan("weixin");
    expect(screen.getByText("bots.weixinScanHint")).toBeTruthy();
    expect(screen.queryByTestId("bot-channel-allow-groups")).toBeNull();
    expect(screen.queryByTestId("bot-scan-manual")).toBeNull();

    fireEvent.click(screen.getByTestId("bot-scan-start"));
    expect((await screen.findByTestId("bot-scan-qr")).textContent).toBe("https://scan.test/1");
    expect(botRequest).toHaveBeenCalledWith("bot.channel.weixin.scan.start.request", {
      workspaceId: "workspace",
      allowGroups: undefined,
    });
    expect(screen.getByText("bots.weixinScanWaiting")).toBeTruthy();
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.channel.weixin.scan.status.request", {
        workspaceId: "workspace",
        scanId: "scan-1",
      }),
    );

    fireEvent.click(screen.getByTestId("bot-scan-open"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://scan.test/1");
  });

  it("cancels a waiting scan on the host and returns to the start view", async () => {
    renderScan("weixin");
    fireEvent.click(screen.getByTestId("bot-scan-start"));
    await screen.findByTestId("bot-scan-qr");
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith(
        "bot.channel.weixin.scan.status.request",
        expect.anything(),
      ),
    );

    fireEvent.click(screen.getByTestId("bot-scan-cancel"));
    expect(botRequest).toHaveBeenCalledWith("bot.channel.weixin.scan.cancel.request", {
      workspaceId: "workspace",
      scanId: "scan-1",
    });
    expect(screen.getByTestId("bot-scan-start")).toBeTruthy();
  });

  it("sends the QQ group choice with the scan request", async () => {
    renderScan("qq");
    expect(screen.getByText("bots.qqScanHint")).toBeTruthy();
    fireEvent.click(screen.getByTestId("bot-channel-allow-groups"));
    expect(screen.getByTestId("bot-channel-allow-groups").getAttribute("aria-checked")).toBe(
      "true",
    );

    fireEvent.click(screen.getByTestId("bot-scan-start"));
    await screen.findByTestId("bot-scan-qr");
    expect(botRequest).toHaveBeenCalledWith("bot.channel.qq.scan.start.request", {
      workspaceId: "workspace",
      allowGroups: true,
    });
  });

  it("finishes when the host reports the scan complete", async () => {
    statuses = [{ state: "complete" }];
    const { onDone } = renderScan("qq");
    fireEvent.click(screen.getByTestId("bot-scan-start"));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["expired", "bots.feishuScanExpired"],
    ["alreadyConnected", "bots.scanAlreadyConnected"],
    ["unavailable", "bots.qqScanUnavailable"],
  ] as const)("explains a scan that failed as %s and can retry", async (reason, message) => {
    statuses = [{ state: "failed", reason }];
    const onEnterManually = vi.fn();
    renderScan("qq", { onEnterManually });
    fireEvent.click(screen.getByTestId("bot-scan-start"));

    expect((await screen.findByTestId("bot-scan-failed")).textContent).toBe(message);
    fireEvent.click(screen.getByTestId("bot-scan-manual"));
    expect(onEnterManually).toHaveBeenCalledTimes(1);

    respond({ scanId: "scan-2", url: "https://scan.test/2" });
    fireEvent.click(screen.getByTestId("bot-scan-retry"));
    expect((await screen.findByTestId("bot-scan-qr")).textContent).toBe("https://scan.test/2");
  });

  it("lets the user leave a failed scan", async () => {
    statuses = [{ state: "failed", reason: "expired" }];
    const { onDone } = renderScan("weixin");
    fireEvent.click(screen.getByTestId("bot-scan-start"));
    await screen.findByTestId("bot-scan-failed");
    fireEvent.click(screen.getByText("common.actions.cancel"));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("shows the start error when the host is disconnected", async () => {
    client.connected = false;
    renderScan("weixin");
    fireEvent.click(screen.getByTestId("bot-scan-start"));
    expect((await screen.findByRole("alert")).textContent).toBe("bots.disconnected");
    expect(botRequest).not.toHaveBeenCalled();
  });

  it("keeps the start button disabled while inactive", () => {
    renderScan("weixin", { active: false });
    expect((screen.getByTestId("bot-scan-start") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("QqManualSetup", () => {
  function renderManual(onDone = vi.fn(), onScanInstead = vi.fn()) {
    renderWithClient(
      <QqManualSetup
        serverId="server"
        workspaceId="workspace"
        channelId="channel-1"
        active
        onDone={onDone}
        onScanInstead={onScanInstead}
      />,
    );
    return { onDone, onScanInstead };
  }

  it("connects with trimmed credentials once both are entered", async () => {
    const { onDone } = renderManual();
    const connect = screen.getByTestId("bot-qq-connect") as HTMLButtonElement;
    expect(connect.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("bots.appId"), { target: { value: " 1024 " } });
    expect(connect.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("bots.feishuAppSecret"), {
      target: { value: " secret " },
    });
    fireEvent.click(screen.getByTestId("bot-channel-allow-groups"));
    expect(connect.disabled).toBe(false);

    fireEvent.click(connect);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(botRequest).toHaveBeenCalledWith("bot.channel.qq.connect.request", {
      workspaceId: "workspace",
      channelId: "channel-1",
      appId: "1024",
      appSecret: "secret",
      allowGroups: true,
    });
  });

  it("shows the connect error and offers scanning instead", async () => {
    client.connected = false;
    const { onDone, onScanInstead } = renderManual();
    fireEvent.change(screen.getByLabelText("bots.appId"), { target: { value: "1024" } });
    fireEvent.change(screen.getByLabelText("bots.feishuAppSecret"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByTestId("bot-qq-connect"));
    expect((await screen.findByRole("alert")).textContent).toBe("bots.disconnected");
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("bot-qq-scan-instead"));
    expect(onScanInstead).toHaveBeenCalledTimes(1);
  });
});
