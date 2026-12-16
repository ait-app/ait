// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SegmentedControl } from "@/components/ui/segmented-control";
import { BotChannels } from "./bot-channels";

const {
  botRequest,
  confirmDialog,
  randomUUID,
  chatReception,
  channelAccess,
  feishuSetup,
  larkSetup,
  telegramSetup,
  scanSetup,
  imessageSetup,
  webhookSetup,
  githubSetup,
  setClipboard,
  electron,
  openExternalUrl,
  openSmsUrl,
} = vi.hoisted(() => ({
  chatReception: { current: false },
  channelAccess: { current: false },
  feishuSetup: { current: false },
  larkSetup: { current: false },
  telegramSetup: { current: false },
  scanSetup: { current: false },
  imessageSetup: { current: false },
  webhookSetup: { current: false },
  githubSetup: { current: false },
  setClipboard: vi.fn(async (_text: string) => true),
  electron: { current: false },
  botRequest: vi.fn(),
  confirmDialog: vi.fn(async (_options: unknown) => true),
  randomUUID: vi.fn(() => "33333333-3333-4333-8333-333333333333"),
  openExternalUrl: vi.fn(async (_url: string) => {}),
  openSmsUrl: vi.fn(async (_url: string) => {}),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => ({ botRequest }) }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        host: {
          serverInfo: {
            features: {
              workspaceBotChatReception: chatReception.current,
              workspaceBotChannelAccess: channelAccess.current,
              workspaceBotFeishuSetup: feishuSetup.current,
              workspaceBotLarkSetup: larkSetup.current,
              workspaceBotTelegramSetup: telegramSetup.current,
              workspaceBotWeixinSetup: scanSetup.current,
              workspaceBotQqSetup: scanSetup.current,
              workspaceBotImessageSetup: imessageSetup.current,
              workspaceBotWebhookSetup: webhookSetup.current,
              workspaceBotGithubSetup: githubSetup.current,
            },
          },
        },
      },
    }),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    options,
    value,
    onValueChange,
  }: React.ComponentProps<typeof SegmentedControl<string>>) => (
    <div>
      {options.map((option) => (
        <button
          key={option.value}
          data-testid={option.testID}
          disabled={option.disabled}
          aria-pressed={option.value === value}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("react-native-svg", () => ({
  SvgXml: ({ xml }: { xml: string }) => <span data-testid="qr-xml">{xml}</span>,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl, openSmsUrl }));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => electron.current,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./styles", () => ({ botStyles: {} }));
vi.mock("./loading", () => ({ BotLoadingSpinner: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog }));
vi.mock("expo-clipboard", () => ({ setStringAsync: setClipboard }));
vi.mock("expo-crypto", () => ({ randomUUID }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    value,
    options,
    onChange,
    testID,
  }: {
    value: string;
    options: { id: string; label: string }[];
    onChange: (value: string) => void;
    testID: string;
  }) => (
    <select data-testid={testID} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <input
      type="checkbox"
      data-testid={testID}
      aria-label={accessibilityLabel}
      checked={value}
      disabled={disabled}
      onChange={() => onValueChange(!value)}
    />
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
    <div>
      <span>{label}</span>
      {children}
    </div>
  ),
  FormTextInput: ({
    onChangeText,
    editable,
    accessibilityLabel,
    secureTextEntry,
  }: {
    onChangeText: (text: string) => void;
    editable?: boolean;
    accessibilityLabel?: string;
    secureTextEntry?: boolean;
  }) => (
    <input
      aria-label={accessibilityLabel}
      type={secureTextEntry ? "password" : "text"}
      disabled={editable === false}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "44444444-4444-4444-8444-444444444444";
const ID_D = "55555555-5555-4555-8555-555555555555";
const telegram = {
  kind: "telegram",
  tokenRef: "env:AIT_SERVER_CREDENTIAL_A",
  allowedSenders: ["1"],
  allowGroups: false,
};
const channels = [
  { id: ID_A, config: { kind: "builtin" }, enabled: true, cursor: null, deleted: false },
  { id: ID_B, config: telegram, enabled: false, cursor: null, deleted: false },
  {
    id: ID_C,
    config: {
      kind: "feishu",
      appId: "cli_x",
      secretRef: "env:AIT_SERVER_CREDENTIAL_F",
      allowedSenders: ["u"],
      allowGroups: true,
    },
    enabled: true,
    cursor: null,
    deleted: false,
  },
  { id: ID_D, config: telegram, enabled: false, cursor: null, deleted: true },
];
let queryClient: QueryClient;

function renderChannels({ readOnly = false, active = true } = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <BotChannels
        serverId="host"
        workspaceId="workspace"
        builtinChannelId={ID_A}
        interactive
        readOnly={readOnly}
        active={active}
      />
    </QueryClientProvider>,
  );
}
function typeInto(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function submitButton() {
  return screen.getByTestId("bot-channel-submit");
}

beforeEach(() => {
  chatReception.current = false;
  channelAccess.current = false;
  feishuSetup.current = false;
  larkSetup.current = false;
  telegramSetup.current = false;
  imessageSetup.current = false;
  webhookSetup.current = false;
  githubSetup.current = false;
  setClipboard.mockClear();
  electron.current = false;
  openExternalUrl.mockClear();
  openSmsUrl.mockClear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  botRequest.mockReset();
  botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "bot.channel.list.request") return { channels };
    if (method === "bot.chat.list.request") return { chats: [] };
    if (method === "bot.channel.types.request")
      return {
        supported: ["builtin", "telegram", "feishu"],
        email: { supported: false, planned: true },
      };
    if (method === "bot.channel.status.request")
      return {
        channelId: params.channelId,
        enabled: true,
        connection: params.channelId === ID_C ? { state: "connecting" } : {},
      };
    if (method === "bot.channel.create.request")
      return { channel: { ...channels[1], id: params.channelId }, created: true };
    if (method === "bot.channel.update.request")
      return { channel: { ...channels[1], enabled: params.enabled } };
    if (method === "bot.channel.delete.request")
      return { deleted: true, channelId: params.channelId };
    throw new Error(`unexpected ${method}`);
  });
  confirmDialog.mockClear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("BotChannels", () => {
  describe("channel access", () => {
    it("is hidden on hosts without channel access", async () => {
      renderChannels();
      await screen.findByTestId(`bot-channel-${ID_B}`);
      expect(screen.queryByTestId(`bot-channel-access-${ID_B}`)).toBeNull();
    });

    it("reads a channel without access as same and saves a new level with its toggle", async () => {
      channelAccess.current = true;
      renderChannels();
      const same = await screen.findByTestId(`bot-channel-access-${ID_B}-same`);
      expect(same.getAttribute("aria-pressed")).toBe("true");
      expect(
        within(screen.getByTestId(`bot-channel-access-${ID_B}`)).getByText(
          "bots.channelAccess.summary.same",
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByTestId(`bot-channel-access-${ID_B}-observe`));
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.update.request", {
          workspaceId: "workspace",
          channelId: ID_B,
          enabled: false,
          access: "observe",
        }),
      );
    });

    it("cannot be changed while the Bot is paused", async () => {
      channelAccess.current = true;
      renderChannels({ active: false });
      const chat = await screen.findByTestId(`bot-channel-access-${ID_C}-chat`);
      expect(chat).toHaveProperty("disabled", true);
    });
  });

  describe("Lark manual setup", () => {
    async function openLark() {
      larkSetup.current = true;
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), {
        target: { value: "lark" },
      });
      await screen.findByTestId("bot-lark-manual-guide");
    }

    it("offers Lark by its own capability without changing the legacy type list", async () => {
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      expect(screen.queryByRole("option", { name: "bots.lark" })).toBeNull();
      cleanup();
      queryClient.clear();
      await openLark();
      expect(screen.getByRole("option", { name: "bots.lark" })).toBeTruthy();
      expect(screen.queryByTestId("bot-feishu-scan-start")).toBeNull();
      expect(screen.queryByTestId("bot-feishu-scan-instead")).toBeNull();
    });

    it("masks the secret and submits to the Lark verification method", async () => {
      const base = botRequest.getMockImplementation();
      botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
        if (method === "bot.channel.lark.connect.request") return { created: true, channel: {} };
        return base?.(method, params);
      });
      await openLark();
      expect(screen.getByLabelText("bots.feishuAppSecret")).toHaveProperty("type", "password");
      typeInto("bots.appId", " cli_lark ");
      typeInto("bots.feishuAppSecret", " test-secret ");
      expect(submitButton()).toHaveProperty("disabled", false);

      fireEvent.click(submitButton());

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.lark.connect.request", {
          workspaceId: "workspace",
          channelId: randomUUID(),
          appId: "cli_lark",
          appSecret: "test-secret",
          allowedSenders: [],
          allowGroups: false,
        }),
      );
      await waitFor(() => expect(screen.queryByTestId("bot-channel-form")).toBeNull());
      expect(
        botRequest.mock.calls.some(([method]) => method === "bot.channel.feishu.connect.request"),
      ).toBe(false);
    });

    it("supports environment references with the Lark kind", async () => {
      await openLark();
      typeInto("bots.appId", "cli_lark");
      typeInto("bots.feishuAppSecret", "env:AIT_SERVER_CREDENTIAL_LARK");

      fireEvent.click(submitButton());

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.create.request", {
          workspaceId: "workspace",
          channelId: randomUUID(),
          enabled: false,
          config: {
            kind: "lark",
            appId: "cli_lark",
            secretRef: "env:AIT_SERVER_CREDENTIAL_LARK",
            allowedSenders: [],
            allowGroups: false,
          },
        }),
      );
    });

    it("labels an existing Lark channel", async () => {
      const base = botRequest.getMockImplementation();
      botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
        if (method === "bot.channel.list.request")
          return {
            channels: [{ ...channels[2], config: { ...channels[2].config, kind: "lark" } }],
          };
        return base?.(method, params);
      });
      renderChannels();
      expect(await screen.findByText("bots.lark · cli_x")).toBeTruthy();
    });
  });

  it("channel_form_requires_env_reference_without_sender_ids", async () => {
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    await screen.findByLabelText("bots.tokenRef");
    typeInto("bots.tokenRef", "123456:plain-token");

    expect(submitButton()).toHaveProperty("disabled", true);
    expect(screen.getByText("bots.channelRefHint")).toBeTruthy();
    typeInto("bots.tokenRef", "env:AIT_SERVER_CREDENTIAL_TELEGRAM");
    expect(submitButton()).toHaveProperty("disabled", false);
    expect(screen.queryByLabelText("bots.allowedSenders")).toBeNull();
  });

  it("creates a disabled telegram channel with workspaceId", async () => {
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    await screen.findByLabelText("bots.tokenRef");
    typeInto("bots.tokenRef", "env:AIT_SERVER_CREDENTIAL_TELEGRAM");

    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.channel.create.request", {
        workspaceId: "workspace",
        channelId: "33333333-3333-4333-8333-333333333333",
        enabled: false,
        config: {
          kind: "telegram",
          tokenRef: "env:AIT_SERVER_CREDENTIAL_TELEGRAM",
          allowedSenders: [],
          allowGroups: false,
        },
      }),
    );
  });

  it("creates a feishu channel from its own fields", async () => {
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    await screen.findByLabelText("bots.tokenRef");
    fireEvent.change(screen.getByTestId("bot-channel-type"), { target: { value: "feishu" } });
    typeInto("bots.appId", "cli_app");
    typeInto("bots.secretRef", "env:AIT_SERVER_CREDENTIAL_FEISHU");

    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith(
        "bot.channel.create.request",
        expect.objectContaining({
          config: {
            kind: "feishu",
            appId: "cli_app",
            secretRef: "env:AIT_SERVER_CREDENTIAL_FEISHU",
            allowedSenders: [],
            allowGroups: false,
          },
        }),
      ),
    );
  });

  it("shows server errors on create", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.channel.list.request") return { channels: [] };
      if (method === "bot.channel.types.request")
        return { supported: ["telegram"], email: { supported: false, planned: false } };
      throw new Error("account already in use");
    });
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    await screen.findByLabelText("bots.tokenRef");
    typeInto("bots.tokenRef", "env:AIT_SERVER_CREDENTIAL_T");

    fireEvent.click(submitButton());
    expect(await screen.findByText("account already in use")).toBeTruthy();
  });

  it("keeps the channel id across retries of one form and renews it for the next form", async () => {
    randomUUID
      .mockReturnValueOnce("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
      .mockReturnValueOnce("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    let creates = 0;
    const fallback = botRequest.getMockImplementation()!;
    botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "bot.channel.create.request" && ++creates < 3)
        throw new Error("Response lost");
      return fallback(method, params);
    });
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    await screen.findByLabelText("bots.tokenRef");
    typeInto("bots.tokenRef", "env:AIT_SERVER_CREDENTIAL_TELEGRAM");

    fireEvent.click(submitButton());
    await screen.findByText("Response lost");
    fireEvent.click(submitButton());
    await waitFor(() => expect(creates).toBe(2));
    await waitFor(() => expect(submitButton()).toHaveProperty("disabled", false));
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.queryByTestId("bot-channel-form")).toBeNull());
    const ids = () =>
      botRequest.mock.calls
        .filter(([method]) => method === "bot.channel.create.request")
        .map(([, params]) => params.channelId);
    expect(ids()).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ]);

    fireEvent.click(screen.getByText("bots.addChannel"));
    await screen.findByLabelText("bots.tokenRef");
    typeInto("bots.tokenRef", "env:AIT_SERVER_CREDENTIAL_TELEGRAM");

    fireEvent.click(submitButton());
    await waitFor(() => expect(ids()).toHaveLength(4));
    expect(ids()[3]).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });

  it("disables adding and toggling while the Bot is paused", async () => {
    renderChannels({ active: false });
    await screen.findByTestId(`bot-channel-${ID_B}`);
    expect(await screen.findByText("bots.resumeToEdit")).toBeTruthy();
    expect(screen.getByTestId("bot-channel-add")).toHaveProperty("disabled", true);
    expect(screen.getByTestId(`bot-channel-enabled-${ID_B}`)).toHaveProperty("disabled", true);
    expect(screen.getByTestId(`bot-channel-delete-${ID_B}`)).toHaveProperty("disabled", false);
  });

  it("hides the resume hint from guests and while the Bot is active", async () => {
    renderChannels();
    await screen.findByTestId(`bot-channel-${ID_B}`);
    expect(screen.queryByText("bots.resumeToEdit")).toBeNull();
    cleanup();
    renderChannels({ readOnly: true, active: false });
    await screen.findByTestId(`bot-channel-${ID_B}`);
    expect(screen.queryByText("bots.resumeToEdit")).toBeNull();
  });

  it("lists only external channels and toggles enabled", async () => {
    renderChannels();
    expect(await screen.findByTestId(`bot-channel-${ID_B}`)).toBeTruthy();
    expect(screen.getByTestId(`bot-channel-${ID_C}`)).toBeTruthy();
    expect(screen.queryByTestId(`bot-channel-${ID_A}`)).toBeNull();
    expect(screen.queryByTestId(`bot-channel-${ID_D}`)).toBeNull();
    expect(await screen.findByText("connecting")).toBeTruthy();
    fireEvent.click(screen.getByTestId(`bot-channel-enabled-${ID_B}`));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.channel.update.request", {
        workspaceId: "workspace",
        channelId: ID_B,
        enabled: true,
      }),
    );
  });

  it("deletes after confirmation", async () => {
    renderChannels();
    fireEvent.click(await screen.findByTestId(`bot-channel-delete-${ID_B}`));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.channel.delete.request", {
        workspaceId: "workspace",
        channelId: ID_B,
      }),
    );
    expect(confirmDialog).toHaveBeenCalledOnce();
  });

  describe("Webhook setup", () => {
    const WEBHOOK_ID = "77777777-7777-4777-8777-777777777777";
    const URL = "https://aitapp.cn/api/v1/automation/ingress/webhook/e1";
    const webhookChannel = {
      id: WEBHOOK_ID,
      config: { kind: "webhook", endpointId: "e1", url: URL },
      enabled: true,
      cursor: null,
      deleted: false,
    };
    function webhookResponses(created: Record<string, unknown>) {
      const base = botRequest.getMockImplementation();
      botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
        if (method === "bot.channel.webhook.create.request") return created;
        if (method === "bot.channel.webhook.rotate.request")
          return { state: "rotated", secret: "s3cret-2", url: URL };
        if (method === "bot.channel.list.request")
          return { channels: [...channels, webhookChannel] };
        return base?.(method, params);
      });
    }
    async function openWebhookForm() {
      renderChannels();
      fireEvent.click(await screen.findByText("bots.addChannel"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), {
        target: { value: "webhook" },
      });
      fireEvent.click(await screen.findByTestId("bot-webhook-create"));
    }

    it("is offered only when the host can ask its center", async () => {
      renderChannels();
      fireEvent.click(await screen.findByText("bots.addChannel"));
      const type = await screen.findByTestId("bot-channel-type");
      expect(type.textContent).not.toContain("bots.webhook");
    });

    it("creates an endpoint and shows its secret once with an example", async () => {
      webhookSetup.current = true;
      webhookResponses({ state: "created", channel: webhookChannel, secret: "s3cret-1" });
      await openWebhookForm();
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.webhook.create.request", {
          workspaceId: "workspace",
        }),
      );
      expect((await screen.findByTestId("bot-webhook-secret-value")).textContent).toBe("s3cret-1");
      expect(screen.getByTestId("bot-webhook-example").textContent).toContain(
        "Authorization: Bearer s3cret-1",
      );
      fireEvent.click(screen.getByTestId("bot-webhook-secret-value-copy"));
      await waitFor(() => expect(setClipboard).toHaveBeenCalledWith("s3cret-1"));
      fireEvent.click(screen.getByTestId("bot-webhook-done"));
      await waitFor(() => expect(screen.queryByTestId("bot-webhook-secret")).toBeNull());
    });

    it("explains a center that cannot create one", async () => {
      webhookSetup.current = true;
      webhookResponses({ state: "failed", reason: "centerOffline" });
      await openWebhookForm();
      expect((await screen.findByTestId("bot-webhook-failure")).textContent).toBe(
        "bots.webhookCenterOffline",
      );
    });

    it("shows the URL and a new secret after confirmation", async () => {
      webhookSetup.current = true;
      webhookResponses({});
      renderChannels();
      const details = await screen.findByTestId(`bot-webhook-details-${WEBHOOK_ID}`);
      expect(
        within(screen.getByTestId(`bot-channel-${WEBHOOK_ID}-card`)).queryByText("bots.webhook"),
      ).toBeNull();
      expect(within(details).getByTestId(`bot-webhook-url-${WEBHOOK_ID}`).textContent).toBe(URL);
      fireEvent.click(within(details).getByTestId(`bot-webhook-rotate-${WEBHOOK_ID}`));
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.webhook.rotate.request", {
          workspaceId: "workspace",
          channelId: WEBHOOK_ID,
        }),
      );
      expect(confirmDialog).toHaveBeenCalledOnce();
      expect((await screen.findByTestId("bot-webhook-secret-value")).textContent).toBe("s3cret-2");
    });
  });

  describe("Feishu setup", () => {
    const SCAN_ID = "66666666-6666-4666-8666-666666666666";
    const URL_TO_SCAN = "https://open.feishu.cn/page/launcher?user_code=A";
    function scanResponses(status: Record<string, unknown>) {
      const base = botRequest.getMockImplementation();
      botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
        if (method === "bot.channel.feishu.scan.start.request") {
          return { scanId: SCAN_ID, url: URL_TO_SCAN, expiresInSeconds: 3600 };
        }
        if (method === "bot.channel.feishu.scan.status.request") return status;
        if (method === "bot.channel.feishu.scan.cancel.request") return { cancelled: true };
        if (method === "bot.channel.feishu.connect.request") {
          return { channel: channels[2], created: true };
        }
        return base?.(method, params);
      });
    }
    async function openForm() {
      feishuSetup.current = true;
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      await screen.findByTestId("bot-channel-form");
    }

    it("keeps chat reception controls out of account setup on shared-context hosts", async () => {
      feishuSetup.current = true;
      chatReception.current = true;
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      await screen.findByTestId("bot-feishu-scan-start");
      expect(screen.queryByTestId("bot-channel-allow-groups")).toBeNull();
    });

    it("defaults to scanning and shows a QR code while waiting", async () => {
      scanResponses({ state: "waiting" });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-channel-allow-groups"));
      fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));

      expect((await screen.findByTestId("qr-xml")).textContent).toContain("<svg");
      expect(botRequest).toHaveBeenCalledWith("bot.channel.feishu.scan.start.request", {
        workspaceId: "workspace",
        allowGroups: true,
      });
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.feishu.scan.status.request", {
          workspaceId: "workspace",
          scanId: SCAN_ID,
        }),
      );
      expect(screen.queryByLabelText("bots.appId")).toBeNull();
    });

    it("closes the form and refreshes when the scan completes", async () => {
      scanResponses({ state: "complete", channel: channels[2] });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));

      await waitFor(() => expect(screen.queryByTestId("bot-channel-form")).toBeNull());
    });

    it.each([false, true])(
      "shows polling errors and retries the same scan (previous waiting status: %s)",
      async (previouslyWaiting) => {
        const error = new Error(
          "Response validation failed for bot.channel.feishu.scan.status.response",
        );
        scanResponses({ state: "waiting" });
        const base = botRequest.getMockImplementation();
        const poll = vi.fn();
        if (previouslyWaiting) poll.mockResolvedValueOnce({ state: "waiting" });
        poll.mockRejectedValueOnce(error);
        let complete!: (value: unknown) => void;
        poll.mockImplementationOnce(() => new Promise((resolve) => (complete = resolve)));
        botRequest.mockImplementation((method: string, params: Record<string, unknown>) =>
          method === "bot.channel.feishu.scan.status.request" ? poll() : base?.(method, params),
        );
        await openForm();
        fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));
        await screen.findByTestId("bot-feishu-scan-qr");
        if (previouslyWaiting) {
          await waitFor(() =>
            expect(
              queryClient.getQueryData(["bot-feishu-scan", "host", "workspace", SCAN_ID]),
            ).toEqual({ state: "waiting" }),
          );
          await act(async () => {
            await queryClient.refetchQueries({ queryKey: ["bot-feishu-scan"] });
          });
        }

        expect((await screen.findByTestId("bot-feishu-scan-error")).textContent).toBe(
          error.message,
        );
        expect(screen.queryByText("bots.feishuScanWaiting")).toBeNull();
        expect(screen.getByTestId("bot-feishu-scan-qr")).toBeTruthy();
        fireEvent.click(screen.getByTestId("bot-feishu-scan-status-retry"));
        await waitFor(() => expect(poll).toHaveBeenCalledTimes(previouslyWaiting ? 3 : 2));
        if (previouslyWaiting) {
          expect(
            (screen.getByTestId("bot-feishu-scan-status-retry") as HTMLButtonElement).disabled,
          ).toBe(true);
        }
        await act(async () => complete({ state: "complete", channel: channels[2] }));

        await waitFor(() => expect(screen.queryByTestId("bot-channel-form")).toBeNull());
        expect(
          botRequest.mock.calls.filter(
            ([method]) => method === "bot.channel.feishu.scan.start.request",
          ),
        ).toHaveLength(1);
        expect(botRequest).not.toHaveBeenCalledWith(
          "bot.channel.feishu.scan.cancel.request",
          expect.anything(),
        );
        expect(botRequest).not.toHaveBeenCalledWith(
          "bot.channel.feishu.connect.request",
          expect.anything(),
        );
        expect(
          botRequest.mock.calls.filter(([method]) => method === "bot.channel.list.request"),
        ).toHaveLength(2);
      },
    );

    it("explains a failed scan and can try again", async () => {
      scanResponses({ state: "failed", reason: "denied" });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));

      expect((await screen.findByTestId("bot-feishu-scan-failed")).textContent).toBe(
        "bots.feishuScanDenied",
      );
      expect(screen.getByTestId("bot-feishu-scan-retry")).toBeTruthy();
      expect(screen.queryByTestId("qr-xml")).toBeNull();
    });

    it("cancels a waiting scan on the host", async () => {
      scanResponses({ state: "waiting" });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));
      fireEvent.click(await screen.findByTestId("bot-feishu-scan-cancel"));

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.feishu.scan.cancel.request", {
          workspaceId: "workspace",
          scanId: SCAN_ID,
        }),
      );
      expect(await screen.findByTestId("bot-feishu-scan-start")).toBeTruthy();
    });

    it("cancels a waiting scan when the form switches away from Feishu", async () => {
      scanResponses({ state: "waiting" });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-feishu-scan-start"));
      await screen.findByTestId("qr-xml");
      fireEvent.change(screen.getByTestId("bot-channel-type"), { target: { value: "telegram" } });

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.feishu.scan.cancel.request", {
          workspaceId: "workspace",
          scanId: SCAN_ID,
        }),
      );
    });

    it("sends a pasted App Secret through the connect request", async () => {
      scanResponses({ state: "waiting" });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-feishu-manual"));
      expect(await screen.findByTestId("bot-feishu-manual-guide")).toBeTruthy();
      typeInto("bots.appId", "cli_x");
      typeInto("bots.feishuAppSecret", " pasted-secret\n");

      fireEvent.click(submitButton());

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.feishu.connect.request", {
          workspaceId: "workspace",
          channelId: "33333333-3333-4333-8333-333333333333",
          appId: "cli_x",
          appSecret: "pasted-secret",
          allowedSenders: [],
          allowGroups: false,
        }),
      );
    });

    it("keeps environment references on the original create request", async () => {
      scanResponses({ state: "waiting" });
      await openForm();
      fireEvent.click(screen.getByTestId("bot-feishu-manual"));
      typeInto("bots.appId", "cli_x");
      typeInto("bots.feishuAppSecret", "env:AIT_SERVER_CREDENTIAL_F");

      fireEvent.click(submitButton());

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith(
          "bot.channel.create.request",
          expect.objectContaining({
            enabled: false,
            config: expect.objectContaining({ secretRef: "env:AIT_SERVER_CREDENTIAL_F" }),
          }),
        ),
      );
    });

    it("hides scanning from hosts that cannot run it", async () => {
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), {
        target: { value: "feishu" },
      });

      expect(await screen.findByLabelText("bots.secretRef")).toBeTruthy();
      expect(screen.queryByTestId("bot-feishu-scan-start")).toBeNull();
    });
  });

  describe("WeChat and QQ setup", () => {
    const channelId = "11111111-1111-4111-8111-111111111111";
    let channels: unknown[];
    const respond = (method: string) => {
      if (method === "bot.channel.list.request") return { channels };
      if (method === "bot.channel.types.request")
        return { supported: ["builtin", "telegram", "feishu"] };
      if (method === "bot.channel.status.request") return { connection: null };
      if (method.endsWith(".scan.start.request"))
        return { scanId: "scan-1", url: "https://example.test/scan", expiresInSeconds: 600 };
      if (method.endsWith(".scan.status.request")) return { state: "waiting" };
      return {};
    };
    const openPicker = async (kind: "weixin" | "qq") => {
      renderChannels();
      fireEvent.click(await screen.findByText("bots.addChannel"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), { target: { value: kind } });
    };

    beforeEach(() => {
      scanSetup.current = true;
      channels = [];
      botRequest.mockImplementation(async (method: string) => respond(method));
    });
    afterEach(() => {
      scanSetup.current = false;
    });

    it("hides both from hosts without the capability", async () => {
      scanSetup.current = false;
      renderChannels();
      fireEvent.click(await screen.findByText("bots.addChannel"));
      const options = (await screen.findByTestId("bot-channel-type")).querySelectorAll("option");
      expect([...options].map((option) => option.value)).toEqual(["telegram", "feishu"]);
    });

    it("scans for WeChat with no group or manual option", async () => {
      await openPicker("weixin");
      expect(screen.queryByTestId("bot-scan-manual")).toBeNull();
      fireEvent.click(await screen.findByTestId("bot-scan-start"));
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.weixin.scan.start.request", {
          workspaceId: "workspace",
          allowGroups: undefined,
        }),
      );
      expect(await screen.findByTestId("qr-xml")).toBeTruthy();
    });

    it("scans for QQ and sends the group choice", async () => {
      await openPicker("qq");
      fireEvent.click(await screen.findByTestId("bot-scan-start"));
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.qq.scan.start.request", {
          workspaceId: "workspace",
          allowGroups: false,
        }),
      );
    });

    it("connects QQ with pasted credentials", async () => {
      await openPicker("qq");
      fireEvent.click(await screen.findByTestId("bot-scan-manual"));
      await screen.findByTestId("bot-qq-manual");
      typeInto("bots.appId", " 10001 ");
      typeInto("bots.feishuAppSecret", " secret ");
      fireEvent.click(screen.getByTestId("bot-qq-connect"));
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.qq.connect.request", {
          workspaceId: "workspace",
          channelId: "33333333-3333-4333-8333-333333333333",
          appId: "10001",
          appSecret: "secret",
          allowGroups: false,
        }),
      );
    });

    const qqChannel = (config: object) => ({
      id: channelId,
      config: { kind: "qq", appId: "1", secretRef: "env:X", ...config },
      enabled: true,
      cursor: null,
      deleted: false,
    });

    it.each([
      { allowedSenders: ["a"], allowGroups: true },
      { allowedSenders: [], allowGroups: false },
      { allowedSenders: ["a"], allowGroups: false },
    ])("QQ channels need no sender pairing: %j", async (config) => {
      channels = [qqChannel(config)];
      renderChannels();
      await screen.findByTestId(`bot-channel-${channelId}`);
      expect(screen.queryByTestId(`bot-qq-pair-${channelId}`)).toBeNull();
      expect(
        botRequest.mock.calls.some(([method]) => method === "bot.channel.qq.pair.request"),
      ).toBe(false);
    });
  });

  describe("guided Telegram setup", () => {
    const PAIRING_ID = "77777777-7777-4777-8777-777777777777";
    const TOKEN = "12345:abcdefghijklmnopqrstuvwxyz0123";
    const LINK = "https://t.me/ait_test_bot?start=code";
    function pairingResponses({
      started = {
        state: "waiting",
        pairingId: PAIRING_ID,
        botUsername: "ait_test_bot",
        url: LINK,
        expiresInSeconds: 600,
      } as Record<string, unknown>,
      status = { state: "waiting" } as Record<string, unknown>,
    } = {}) {
      const base = botRequest.getMockImplementation();
      botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
        if (method === "bot.channel.telegram.pair.start.request") return started;
        if (method === "bot.channel.telegram.pair.status.request") return status;
        if (method === "bot.channel.telegram.pair.cancel.request") return { cancelled: true };
        return base?.(method, params);
      });
    }
    async function openForm() {
      telegramSetup.current = true;
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      await screen.findByTestId("bot-telegram-guide");
    }
    function submitToken(token = TOKEN) {
      typeInto("bots.telegramToken", token);
      fireEvent.click(screen.getByTestId("bot-telegram-continue"));
    }

    it("guides through BotFather and shows the link to tap Start", async () => {
      pairingResponses();
      await openForm();
      expect(screen.getByTestId("bot-telegram-botfather-qr")).toBeTruthy();
      expect(screen.getByText("1. bots.telegramGuideStep1")).toBeTruthy();
      submitToken(` ${TOKEN}\n`);

      expect(await screen.findByTestId("bot-telegram-pair-qr")).toBeTruthy();
      expect(botRequest).toHaveBeenCalledWith("bot.channel.telegram.pair.start.request", {
        workspaceId: "workspace",
        token: TOKEN,
        allowGroups: false,
      });
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.telegram.pair.status.request", {
          workspaceId: "workspace",
          pairingId: PAIRING_ID,
        }),
      );
    });

    it("closes the form when pairing completes", async () => {
      pairingResponses({ status: { state: "complete", channel: channels[1] } });
      await openForm();
      submitToken();

      await waitFor(() => expect(screen.queryByTestId("bot-channel-form")).toBeNull());
    });

    it("keeps the form and explains a rejected token", async () => {
      pairingResponses({ started: { state: "failed", reason: "invalidToken" } });
      await openForm();
      submitToken();

      expect((await screen.findByTestId("bot-telegram-failure")).textContent).toBe(
        "bots.telegramInvalidToken",
      );
      expect(screen.queryByTestId("bot-telegram-pair-qr")).toBeNull();
    });

    it("explains that a bot is already connected", async () => {
      pairingResponses({ started: { state: "failed", reason: "alreadyConnected" } });
      await openForm();
      submitToken();

      expect((await screen.findByTestId("bot-telegram-failure")).textContent).toBe(
        "bots.telegramAlreadyConnected",
      );
    });

    it("returns to the form when pairing fails", async () => {
      pairingResponses({ status: { state: "failed", reason: "pollingConflict" } });
      await openForm();
      submitToken();

      expect((await screen.findByTestId("bot-telegram-failure")).textContent).toBe(
        "bots.telegramPollingConflict",
      );
    });

    it("cancels a waiting pairing on the host", async () => {
      pairingResponses();
      await openForm();
      submitToken();
      fireEvent.click(await screen.findByTestId("bot-telegram-pair-cancel"));

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.telegram.pair.cancel.request", {
          workspaceId: "workspace",
          pairingId: PAIRING_ID,
        }),
      );
      expect(await screen.findByTestId("bot-telegram-guide")).toBeTruthy();
    });

    it("cancels a waiting pairing when the form closes", async () => {
      pairingResponses();
      feishuSetup.current = false;
      await openForm();
      submitToken();
      await screen.findByTestId("bot-telegram-pair-qr");
      fireEvent.change(screen.getByTestId("bot-channel-type"), { target: { value: "feishu" } });

      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.telegram.pair.cancel.request", {
          workspaceId: "workspace",
          pairingId: PAIRING_ID,
        }),
      );
    });

    it("can switch to the environment variable form and back", async () => {
      await openForm();
      fireEvent.click(screen.getByTestId("bot-telegram-use-environment"));
      expect(await screen.findByLabelText("bots.tokenRef")).toBeTruthy();

      fireEvent.click(screen.getByTestId("bot-telegram-use-guided"));
      expect(await screen.findByTestId("bot-telegram-guide")).toBeTruthy();
    });

    it("keeps the original form on hosts without guided setup", async () => {
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));

      expect(await screen.findByLabelText("bots.tokenRef")).toBeTruthy();
      expect(screen.queryByTestId("bot-telegram-guide")).toBeNull();
    });
  });

  describe("guided iMessage setup", () => {
    const PAIRING_ID = "88888888-8888-4888-8888-888888888888";
    const API_KEY = "pho_sk_secret";
    const SMS_URL = "sms:+14155550100&body=ait-abcd";
    let channels: unknown[];
    function respond({
      supported = ["builtin", "telegram"],
      started = {
        state: "waiting",
        pairingId: PAIRING_ID,
        phoneNumber: "+14155550100",
        code: "ait-abcd",
        url: SMS_URL,
        expiresInSeconds: 600,
      } as Record<string, unknown>,
      status = { state: "waiting" } as Record<string, unknown>,
    } = {}) {
      botRequest.mockImplementation(async (method: string) => {
        if (method === "bot.channel.list.request") return { channels };
        if (method === "bot.channel.types.request") return { supported };
        if (method === "bot.channel.status.request") return { connection: null };
        if (method === "bot.channel.imessage.pair.start.request") return started;
        if (method === "bot.channel.imessage.pair.status.request") return status;
        if (method === "bot.channel.imessage.pair.cancel.request") return { cancelled: true };
        throw new Error(`unexpected ${method}`);
      });
    }
    async function openForm() {
      imessageSetup.current = true;
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), {
        target: { value: "photon_imessage" },
      });
      await screen.findByTestId("bot-imessage-guide");
    }
    function submit() {
      typeInto("bots.imessageProjectId", " project-1 ");
      typeInto("bots.imessageApiKey", ` ${API_KEY}\n`);
      typeInto("bots.imessageHandle", " +14155550123 ");
      fireEvent.click(screen.getByTestId("bot-imessage-continue"));
    }
    async function optionsFor(supported: string[]) {
      respond({ supported });
      renderChannels();
      fireEvent.click(await screen.findByTestId("bot-channel-add"));
      const select = await screen.findByTestId("bot-channel-type");
      return [...select.querySelectorAll("option")].map((option) => option.value);
    }

    beforeEach(() => {
      channels = [];
    });

    it("offers iMessage only when the host advertises the pairing methods", async () => {
      imessageSetup.current = true;
      expect(await optionsFor(["builtin", "telegram"])).toEqual(["telegram", "photon_imessage"]);
      cleanup();
      queryClient.clear();
      imessageSetup.current = false;
      expect(await optionsFor(["builtin", "telegram"])).toEqual(["telegram"]);
    });

    it("explains Photon, keeps the key masked, and offers no group option", async () => {
      respond();
      await openForm();
      expect(screen.getByText("1. bots.imessageGuideStep1")).toBeTruthy();
      expect(screen.getByTestId("bot-imessage-privacy").textContent).toBe(
        "bots.imessagePrivacyNotice",
      );
      expect(screen.getByLabelText("bots.imessageApiKey")).toHaveProperty("type", "password");
      expect(screen.queryByText("bots.allowGroups")).toBeNull();
      fireEvent.click(screen.getByTestId("bot-imessage-photon-open"));
      expect(openExternalUrl).toHaveBeenCalledWith("https://app.beta.photon.codes");
    });

    it("requires every field before continuing", async () => {
      respond();
      await openForm();
      const next = screen.getByTestId("bot-imessage-continue");
      expect(next).toHaveProperty("disabled", true);
      typeInto("bots.imessageProjectId", "project-1");
      typeInto("bots.imessageApiKey", API_KEY);
      expect(next).toHaveProperty("disabled", true);
      typeInto("bots.imessageHandle", "me@example.test");
      expect(next).toHaveProperty("disabled", false);
    });

    it("starts pairing with trimmed fields and shows how to send the code", async () => {
      respond();
      await openForm();
      submit();

      expect(await screen.findByTestId("bot-imessage-pair-qr")).toBeTruthy();
      expect(botRequest).toHaveBeenCalledWith("bot.channel.imessage.pair.start.request", {
        workspaceId: "workspace",
        projectId: "project-1",
        apiKey: API_KEY,
        handle: "+14155550123",
      });
      expect(screen.getByTestId("bot-imessage-pair-number").textContent).toBe("+14155550100");
      expect(screen.getByTestId("bot-imessage-pair-code").textContent).toBe("ait-abcd");
      expect(screen.getByTestId("bot-imessage-pair-waiting").textContent).toBe(
        "bots.imessagePairWaiting",
      );
      fireEvent.click(screen.getByTestId("bot-imessage-pair-open"));
      expect(openSmsUrl).toHaveBeenCalledWith(SMS_URL);
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.imessage.pair.status.request", {
          workspaceId: "workspace",
          pairingId: PAIRING_ID,
        }),
      );
    });

    it("leaves the QR as the way in on desktop, which cannot open sms links", async () => {
      electron.current = true;
      respond();
      await openForm();
      submit();
      expect(await screen.findByTestId("bot-imessage-pair-qr")).toBeTruthy();
      expect(screen.queryByTestId("bot-imessage-pair-open")).toBeNull();
    });

    it("closes the form when pairing completes", async () => {
      respond({ status: { state: "complete", channel: {} } });
      await openForm();
      submit();
      await waitFor(() => expect(screen.queryByTestId("bot-channel-form")).toBeNull());
    });

    it.each([
      ["invalidKey", "bots.imessageInvalidKey"],
      ["invalidHandle", "bots.imessageInvalidHandle"],
      ["dedicatedLine", "bots.imessageDedicatedLine"],
      ["alreadyConnected", "bots.imessageAlreadyConnected"],
      ["unavailable", "bots.imessageUnavailable"],
    ])("explains a %s rejection on the form", async (reason, message) => {
      respond({ started: { state: "failed", reason } });
      await openForm();
      submit();
      expect((await screen.findByTestId("bot-imessage-failure")).textContent).toBe(message);
      expect(screen.queryByTestId("bot-imessage-pair-qr")).toBeNull();
    });

    it("returns to the form when the code expires", async () => {
      respond({ status: { state: "failed", reason: "expired" } });
      await openForm();
      submit();
      expect((await screen.findByTestId("bot-imessage-failure")).textContent).toBe(
        "bots.imessageExpired",
      );
      expect(screen.queryByTestId("bot-imessage-pair-qr")).toBeNull();
    });

    it("cancels the pairing on the host", async () => {
      respond();
      await openForm();
      submit();
      fireEvent.click(await screen.findByTestId("bot-imessage-pair-cancel"));
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.channel.imessage.pair.cancel.request", {
          workspaceId: "workspace",
          pairingId: PAIRING_ID,
        }),
      );
      expect(await screen.findByTestId("bot-imessage-guide")).toBeTruthy();
    });

    it("labels a connected channel as iMessage", async () => {
      channels = [
        {
          id: ID_B,
          config: {
            kind: "photon_imessage",
            projectId: "project-1",
            keyRef: "env:AIT_SERVER_CREDENTIAL_STORED_X",
            allowedSenders: ["+14155550123"],
          },
          enabled: true,
          cursor: null,
          deleted: false,
        },
      ];
      respond();
      imessageSetup.current = true;
      renderChannels();
      expect(await screen.findByText("bots.imessage")).toBeTruthy();
    });
  });

  it("is read-only for guests", async () => {
    renderChannels({ readOnly: true });
    await screen.findByTestId(`bot-channel-${ID_B}`);
    expect(screen.queryByText("bots.addChannel")).toBeNull();
    expect(screen.queryByTestId(`bot-channel-delete-${ID_B}`)).toBeNull();
    expect(screen.getByTestId(`bot-channel-enabled-${ID_B}`)).toHaveProperty("disabled", true);
    await act(async () => {});
  });
});

it("does not show or poll reception settings for Telegram-only accounts", async () => {
  chatReception.current = true;
  const original = botRequest.getMockImplementation()!;
  botRequest.mockImplementation((method: string, params: Record<string, unknown>) =>
    method === "bot.channel.list.request"
      ? Promise.resolve({
          channels: channels.filter((channel) => channel.config.kind !== "feishu"),
        })
      : original(method, params),
  );
  renderChannels();
  await screen.findByTestId(`bot-channel-${ID_B}`);
  expect(screen.queryByText("bots.chatReception")).toBeNull();
  expect(botRequest.mock.calls.some(([method]) => method === "bot.chat.list.request")).toBe(false);
});
it("places the reception empty state and retry inside its platform account", async () => {
  chatReception.current = true;
  const original = botRequest.getMockImplementation()!;
  botRequest.mockImplementation((method: string, params: Record<string, unknown>) =>
    method === "bot.chat.list.request"
      ? Promise.reject(new Error("Chat read failed"))
      : original(method, params),
  );
  renderChannels();
  const account = await screen.findByTestId(`bot-channel-${ID_C}`);
  await waitFor(() => expect(account.textContent).toContain("Chat read failed"));
  botRequest.mockImplementation(original);
  fireEvent.click(screen.getByTestId(`bot-chat-retry-${ID_C}`));
  await waitFor(() => expect(account.textContent).toContain("bots.noExternalChats"));
  expect(screen.getByTestId(`bot-channel-${ID_C}-card`)).toBeTruthy();
});
it("dims disabled reception dropdown triggers while the Bot is paused", async () => {
  chatReception.current = true;
  const original = botRequest.getMockImplementation()!;
  botRequest.mockImplementation((method: string, params: Record<string, unknown>) =>
    method === "bot.chat.list.request"
      ? Promise.resolve({
          chats: [
            {
              channelId: ID_C,
              peer: "oc_paused",
              group: true,
              enabled: true,
              listenAllMessages: false,
            },
          ],
        })
      : original(method, params),
  );
  renderChannels({ active: false });
  const trigger = await screen.findByTestId(`bot-chat-policy-${ID_C}-oc_paused-trigger`);
  expect(trigger.getAttribute("aria-disabled")).toBe("true");
  expect(getComputedStyle(trigger.firstElementChild!).opacity).toBe("0.5");
});

describe("BotChannels edge cases", () => {
  function respondWith(overrides: (method: string, params: Record<string, unknown>) => unknown) {
    const base = botRequest.getMockImplementation();
    botRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      const result = await overrides(method, params);
      return result === undefined ? base?.(method, params) : result;
    });
  }

  it("shows the connection error a channel reports", async () => {
    respondWith((method, params) =>
      method === "bot.channel.status.request" && params.channelId === ID_B
        ? { connection: { error: "token revoked", state: "failed" } }
        : undefined,
    );
    renderChannels();
    expect(await screen.findByText("token revoked")).toBeTruthy();
  });

  it("keeps a channel when the delete confirmation is declined", async () => {
    confirmDialog.mockResolvedValueOnce(false);
    renderChannels();
    fireEvent.click(await screen.findByTestId(`bot-channel-delete-${ID_B}`));
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce());
    expect(botRequest).not.toHaveBeenCalledWith("bot.channel.delete.request", expect.anything());
  });

  it("reloads the channel list after a failed load", async () => {
    let failures = 1;
    respondWith((method) => {
      if (method === "bot.channel.list.request" && failures > 0) {
        failures -= 1;
        throw new Error("list unavailable");
      }
      return undefined;
    });
    renderChannels();
    expect(await screen.findByText("list unavailable")).toBeTruthy();
    fireEvent.click(screen.getByText("bots.reload"));
    expect(await screen.findByTestId(`bot-channel-${ID_B}`)).toBeTruthy();
    expect(screen.queryByText("list unavailable")).toBeNull();
  });

  it("sends the group choice with a new Telegram channel", async () => {
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    typeInto("bots.tokenRef", "env:AIT_SERVER_CREDENTIAL_TELEGRAM");
    fireEvent.click(screen.getByTestId("bot-channel-allow-groups"));
    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith(
        "bot.channel.create.request",
        expect.objectContaining({ config: expect.objectContaining({ allowGroups: true }) }),
      ),
    );
  });

  it("returns from manual QQ entry to scanning", async () => {
    scanSetup.current = true;
    try {
      renderChannels();
      fireEvent.click(await screen.findByText("bots.addChannel"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), {
        target: { value: "qq" },
      });
      fireEvent.click(await screen.findByTestId("bot-scan-manual"));
      fireEvent.click(await screen.findByTestId("bot-qq-scan-instead"));
      expect(await screen.findByTestId("bot-scan-start")).toBeTruthy();
      expect(screen.queryByTestId("bot-qq-manual")).toBeNull();
    } finally {
      scanSetup.current = false;
    }
  });

  it("returns from the manual Feishu guide to scanning", async () => {
    feishuSetup.current = true;
    renderChannels();
    fireEvent.click(await screen.findByText("bots.addChannel"));
    fireEvent.click(await screen.findByTestId("bot-feishu-manual"));
    fireEvent.click(await screen.findByTestId("bot-feishu-scan-instead"));
    expect(await screen.findByTestId("bot-feishu-scan-start")).toBeTruthy();
    expect(screen.queryByTestId("bot-feishu-manual-guide")).toBeNull();
  });

  describe("GitHub channels", () => {
    const GITHUB_ID = "88888888-8888-4888-8888-888888888888";
    const githubChannel = {
      id: GITHUB_ID,
      enabled: true,
      cursor: null,
      deleted: false,
      config: {
        kind: "github",
        appId: "42",
        privateKeyRef: "env:AIT_SERVER_CREDENTIAL_KEY",
        webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_HOOK",
        installationId: "77",
        mention: "ait-review",
        statusLanguage: "en",
        repositories: [{ fullName: "acme/api", projectId: "p", allowedSenders: ["alice"] }],
      },
    };

    beforeEach(() => {
      githubSetup.current = true;
    });

    it("opens the GitHub form for an existing channel and closes it again", async () => {
      respondWith((method) =>
        method === "bot.channel.list.request" ? { channels: [githubChannel] } : undefined,
      );
      renderChannels();
      fireEvent.click(await screen.findByTestId(`bot-github-manage-${GITHUB_ID}`));
      expect(await screen.findByText("bots.githubChannel.edit")).toBeTruthy();
      const listCalls = () =>
        botRequest.mock.calls.filter(([method]) => method === "bot.channel.list.request").length;
      const before = listCalls();

      fireEvent.click(
        within(screen.getByTestId("github-channel-form")).getByText("common.actions.cancel"),
      );
      await waitFor(() => expect(screen.queryByTestId("github-channel-form")).toBeNull());
      await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    });

    it("offers GitHub as a new channel kind", async () => {
      renderChannels();
      fireEvent.click(await screen.findByText("bots.addChannel"));
      fireEvent.change(await screen.findByTestId("bot-channel-type"), {
        target: { value: "github" },
      });
      expect(await screen.findByText("bots.githubChannel.add")).toBeTruthy();
    });
  });
});
