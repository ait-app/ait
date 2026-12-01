// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TelegramGuidedSetup } from "./telegram-setup";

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

function renderGuide(props: { onDone?: () => void; onUseEnvironment?: () => void } = {}) {
  const onDone = props.onDone ?? vi.fn();
  const onUseEnvironment = props.onUseEnvironment ?? vi.fn();
  renderWithClient(
    <TelegramGuidedSetup
      serverId="server"
      workspaceId="workspace"
      active
      onDone={onDone}
      onUseEnvironment={onUseEnvironment}
    />,
  );
  return { onDone, onUseEnvironment };
}

describe("TelegramGuidedSetup", () => {
  it("opens BotFather and switches to environment setup", () => {
    const { onUseEnvironment } = renderGuide();
    fireEvent.click(screen.getByTestId("bot-telegram-botfather-open"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://t.me/BotFather");
    fireEvent.click(screen.getByTestId("bot-telegram-use-environment"));
    expect(onUseEnvironment).toHaveBeenCalledTimes(1);
  });

  it("pairs with the trimmed token and group choice, then opens the pairing link", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.channel.telegram.pair.start.request") {
        return {
          state: "waiting",
          pairingId: "pair-1",
          url: "https://t.me/ait_bot?start=x",
          botUsername: "ait_bot",
        };
      }
      if (method === "bot.channel.telegram.pair.status.request") return { state: "waiting" };
      return {};
    });
    renderGuide();
    const submit = screen.getByTestId("bot-telegram-continue") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("bots.telegramToken"), {
      target: { value: " 123:abc " },
    });
    fireEvent.click(screen.getByTestId("bot-channel-allow-groups"));
    fireEvent.click(submit);

    expect(await screen.findByTestId("bot-telegram-pair-qr")).toBeTruthy();
    expect(botRequest).toHaveBeenCalledWith("bot.channel.telegram.pair.start.request", {
      workspaceId: "workspace",
      token: "123:abc",
      allowGroups: true,
    });
    fireEvent.click(screen.getByTestId("bot-telegram-pair-open"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://t.me/ait_bot?start=x");
  });

  it("explains a token the host rejected", async () => {
    botRequest.mockResolvedValue({ state: "failed", reason: "invalidToken" });
    renderGuide();
    fireEvent.change(screen.getByLabelText("bots.telegramToken"), { target: { value: "bad" } });
    fireEvent.click(screen.getByTestId("bot-telegram-continue"));
    expect((await screen.findByTestId("bot-telegram-failure")).textContent).toBe(
      "bots.telegramInvalidToken",
    );
  });

  it("reports a disconnected host", async () => {
    client.connected = false;
    renderGuide();
    fireEvent.change(screen.getByLabelText("bots.telegramToken"), { target: { value: "123:abc" } });
    fireEvent.click(screen.getByTestId("bot-telegram-continue"));
    expect((await screen.findByRole("alert")).textContent).toBe("bots.disconnected");
    expect(botRequest).not.toHaveBeenCalled();
  });
});
