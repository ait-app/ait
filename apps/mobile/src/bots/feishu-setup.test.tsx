// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeishuScanSetup } from "./feishu-setup";

const { botRequest, client, openExternalUrl } = vi.hoisted(() => ({
  botRequest: vi.fn(),
  client: { connected: true },
  openExternalUrl: vi.fn(async (_url: string) => {}),
}));

vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));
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

function renderWithClient(node: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  client.connected = true;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

let statuses: Array<{ state: string; reason?: string }> = [];

function respond() {
  botRequest.mockImplementation(async (method: string) => {
    if (method === "bot.channel.feishu.scan.start.request") {
      return { scanId: `scan-${botRequest.mock.calls.length}`, url: "https://feishu.test/scan" };
    }
    if (method === "bot.channel.feishu.scan.status.request")
      return statuses.shift() ?? { state: "waiting" };
    return {};
  });
}

function renderScan() {
  const onDone = vi.fn();
  renderWithClient(
    <FeishuScanSetup
      serverId="server"
      workspaceId="workspace"
      active
      onDone={onDone}
      onEnterManually={vi.fn()}
    />,
  );
  return { onDone };
}

describe("FeishuScanSetup", () => {
  beforeEach(() => {
    statuses = [];
    respond();
  });

  it("opens the scan link while waiting", async () => {
    renderScan();
    fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));
    await screen.findByTestId("bot-feishu-scan-qr");
    fireEvent.click(screen.getByTestId("bot-feishu-scan-open"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://feishu.test/scan");
  });

  it("starts a fresh scan after a denied one", async () => {
    statuses = [{ state: "failed", reason: "denied" }];
    renderScan();
    fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));
    expect((await screen.findByTestId("bot-feishu-scan-failed")).textContent).toBe(
      "bots.feishuScanDenied",
    );

    fireEvent.click(screen.getByTestId("bot-feishu-scan-retry"));
    await screen.findByTestId("bot-feishu-scan-qr");
    expect(
      botRequest.mock.calls.filter(
        ([method]) => method === "bot.channel.feishu.scan.start.request",
      ),
    ).toHaveLength(2);
  });

  it("reports a disconnected host", async () => {
    client.connected = false;
    renderScan();
    fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));
    expect((await screen.findByRole("alert")).textContent).toBe("bots.disconnected");
    expect(botRequest).not.toHaveBeenCalled();
  });
});
