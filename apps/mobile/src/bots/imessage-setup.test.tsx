// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImessageGuidedSetup } from "./imessage-setup";

const { botRequest, client, openExternalUrl, openSmsUrl } = vi.hoisted(() => ({
  botRequest: vi.fn(),
  client: { connected: true },
  openExternalUrl: vi.fn(async (_url: string) => {}),
  openSmsUrl: vi.fn(async (_url: string) => {}),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (client.connected ? { botRequest } : null),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl, openSmsUrl }));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => false,
}));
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

function renderGuide() {
  renderWithClient(
    <ImessageGuidedSetup serverId="server" workspaceId="workspace" active onDone={vi.fn()} />,
  );
}

function fillCredentials() {
  fireEvent.change(screen.getByLabelText("bots.imessageProjectId"), { target: { value: "proj" } });
  fireEvent.change(screen.getByLabelText("bots.imessageApiKey"), { target: { value: "key" } });
  fireEvent.change(screen.getByLabelText("bots.imessageHandle"), {
    target: { value: "me@icloud.com" },
  });
}

beforeEach(() => {
  client.connected = true;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ImessageGuidedSetup", () => {
  it("reports a disconnected host without sending the credentials", async () => {
    client.connected = false;
    renderGuide();
    fillCredentials();
    fireEvent.click(screen.getByTestId("bot-imessage-continue"));
    expect((await screen.findByRole("alert")).textContent).toBe("bots.disconnected");
    expect(botRequest).not.toHaveBeenCalled();
  });

  it("keeps the pairing code on screen when Messages cannot open the link", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.channel.imessage.pair.start.request") {
        return {
          state: "waiting",
          pairingId: "pair-1",
          phoneNumber: "+14155550100",
          code: "ait-1234",
          url: "sms:+14155550100&body=ait-1234",
          expiresInSeconds: 600,
        };
      }
      return { state: "waiting" };
    });
    openSmsUrl.mockRejectedValueOnce(new Error("no Messages app"));
    renderGuide();
    fillCredentials();
    fireEvent.click(screen.getByTestId("bot-imessage-continue"));

    fireEvent.click(await screen.findByTestId("bot-imessage-pair-open"));
    await waitFor(() => expect(openSmsUrl).toHaveBeenCalledWith("sms:+14155550100&body=ait-1234"));
    expect(screen.getByTestId("bot-imessage-pair-code").textContent).toBe("ait-1234");
  });
});
