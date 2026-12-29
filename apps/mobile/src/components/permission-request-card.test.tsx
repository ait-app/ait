// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { i18n } from "@/i18n/i18next";
import type { PendingPermission } from "@/types/shared";
import { PermissionRequestCard } from "./permission-request-card";
import {
  PermissionOutcomeUnknownError,
  PermissionResponses,
} from "@ait/client/internal/daemon-client";

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/tool-call-details", () => ({
  ToolCallDetailsContent: ({ detail }: { detail: unknown }) => (
    <pre data-testid="tool-detail">{JSON.stringify(detail)}</pre>
  ),
}));
vi.mock("@/components/plan-card", () => ({
  PlanCard: ({ footer }: { footer: React.ReactNode }) => <div>{footer}</div>,
}));
vi.mock("@/components/question-form-card", () => ({
  QuestionFormCard: ({
    onRespond,
    isResponding,
  }: {
    onRespond: (response: unknown) => void;
    isResponding: boolean;
  }) => (
    <button
      disabled={isResponding}
      onClick={() => onRespond({ behavior: "allow", updatedInput: { answers: { choice: "yes" } } })}
    >
      Answer question
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    onPress,
    children,
    disabled,
    testID,
    variant,
  }: {
    onPress: () => void;
    children: React.ReactNode;
    disabled: boolean;
    testID: string;
    variant?: string;
  }) => (
    <button data-testid={testID} data-variant={variant} onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));

const permission: PendingPermission = {
  key: "request-key",
  agentId: "agent-1",
  request: {
    id: "request-1",
    provider: "codex",
    name: "shell",
    kind: "tool",
    title: "Run tests?",
    actions: [
      { id: "provider-allow-once", label: "Allow once", behavior: "allow", variant: "primary" },
      { id: "provider-deny", label: "Deny", behavior: "deny", variant: "danger" },
    ],
  },
};

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount(
  client: unknown,
  request = permission,
  options: {
    panel?: boolean;
    compact?: boolean;
    onOpenDetails?: () => void;
    onOpenSession?: () => void;
  } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PermissionRequestCard
        panel
        permission={request}
        client={client as DaemonClient | null}
        {...options}
      />
    </QueryClientProvider>,
  );
}

describe("AIT Agent approval translations", () => {
  const bash: PendingPermission = {
    ...permission,
    request: {
      ...permission.request,
      provider: "ait-agent",
      name: "bash",
      title: "Run Bash command on host",
      description:
        "This command can access files outside the project and the network. Its output goes to the model.",
      detail: { type: "shell", command: "python3 hello.py", cwd: "/tmp/hello" },
      actions: [
        { id: "deny", label: "Deny", behavior: "deny", variant: "danger", intent: "dismiss" },
        { id: "allow", label: "Approve once", behavior: "allow", variant: "primary" },
      ],
    },
  };

  it.each([
    ["write_file", "Create file", "创建文件"],
    ["edit_file", "Edit file", "编辑文件"],
    ["edit_file", "Replace file", "替换文件"],
  ])("keeps the original path for %s / %s", async (name, title, translated) => {
    await i18n.changeLanguage("zh-CN");
    const path = "src/Deny/Approve once.ts";
    mount(null, {
      ...permission,
      request: { ...permission.request, provider: "ait-agent", name, title, description: path },
    });
    expect(screen.getByText(translated)).toBeTruthy();
    expect(screen.getByText(path)).toBeTruthy();
  });

  it.each([
    ["仅批准一次", "allow", false],
    ["拒绝", "deny", true],
  ] as const)("preserves the host action for %s", async (label, id, compact) => {
    await i18n.changeLanguage("zh-CN");
    const respondToPermissionAndWait = vi.fn().mockResolvedValue({});
    const original = structuredClone(bash.request);
    mount({ respondToPermissionAndWait }, bash, { compact, panel: false });
    if (compact) {
      expect(screen.getByText(/python3 hello.py/)).toBeTruthy();
    } else {
      expect(screen.getByText("在主机上运行 Bash 命令")).toBeTruthy();
      expect(
        screen.getByText("此命令可以访问项目外的文件和网络。命令输出会发送给模型。"),
      ).toBeTruthy();
      expect(screen.getByTestId("tool-detail").textContent).toContain("python3 hello.py");
    }
    fireEvent.click(screen.getByText(label));
    await waitFor(() =>
      expect(respondToPermissionAndWait).toHaveBeenCalledWith(
        "agent-1",
        "request-1",
        expect.objectContaining({ behavior: id, selectedActionId: id }),
      ),
    );
    expect(bash.request).toEqual(original);
  });

  it("leaves provider-specific and new host warnings intact", async () => {
    await i18n.changeLanguage("zh-CN");
    const view = mount(null, { ...bash, request: { ...bash.request, provider: "codex" } });
    expect(screen.getByText("Run Bash command on host")).toBeTruthy();
    expect(screen.getByText("Approve once")).toBeTruthy();
    view.unmount();
    mount(null, { ...bash, request: { ...bash.request, description: "Additional host warning" } });
    expect(screen.getByText("Additional host warning")).toBeTruthy();
  });
});

describe("shared permission card", () => {
  it("opens the full question from a compact card without approving it", () => {
    const onOpenDetails = vi.fn();
    const respondToPermissionAndWait = vi.fn();
    mount(
      { respondToPermissionAndWait },
      { ...permission, request: { ...permission.request, kind: "question" } },
      { compact: true, onOpenDetails },
    );
    fireEvent.click(screen.getByTestId("task-answer"));
    expect(onOpenDetails).toHaveBeenCalledOnce();
    expect(respondToPermissionAndWait).not.toHaveBeenCalled();
  });

  it("keeps additional command arguments visible in the compact request summary", () => {
    mount(
      null,
      {
        ...permission,
        request: {
          ...permission.request,
          name: "commandExecution",
          input: { command: "npm test", env: { TARGET: "production" } },
        },
      },
      { compact: true },
    );
    expect(screen.getByText(/TARGET.*production/)).toBeTruthy();
    expect((screen.getByText("Allow once") as HTMLButtonElement).disabled).toBe(true);
  });

  it("locks the card and detail actions together while the same request is pending", async () => {
    let finish!: (value: unknown) => void;
    const respondToPermissionAndWait = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const queryClient = new QueryClient();
    const client = { respondToPermissionAndWait } as unknown as DaemonClient;
    render(
      <QueryClientProvider client={queryClient}>
        <PermissionRequestCard compact permission={permission} client={client} />
        <PermissionRequestCard panel permission={permission} client={client} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getAllByText("Allow once")[0]);
    await waitFor(() =>
      expect(
        screen.getAllByText("Deny").every((button) => (button as HTMLButtonElement).disabled),
      ).toBe(true),
    );
    expect(respondToPermissionAndWait).toHaveBeenCalledOnce();
    finish({});
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  });

  it("sends the provider action ID and locks duplicate responses until resolution", async () => {
    let finish!: (value: unknown) => void;
    const respondToPermissionAndWait = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mount({ respondToPermissionAndWait });
    fireEvent.click(screen.getByText("Allow once"));
    await waitFor(() =>
      expect(respondToPermissionAndWait).toHaveBeenCalledWith("agent-1", "request-1", {
        behavior: "allow",
        selectedActionId: "provider-allow-once",
      }),
    );
    expect((screen.getByText("Deny") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Allow once"));
    expect(respondToPermissionAndWait).toHaveBeenCalledTimes(1);
    finish({});
    await waitFor(() =>
      expect((screen.getByText("Allow once") as HTMLButtonElement).disabled).toBe(true),
    );
  });

  it("shows errors and permits retrying the exact denial action", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const respondToPermissionAndWait = vi
      .fn()
      .mockRejectedValueOnce(new Error("Connection closed"))
      .mockResolvedValue({});
    mount({ respondToPermissionAndWait });
    fireEvent.click(screen.getByText("Deny"));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toBe("Connection closed");
    expect((screen.getByText("Deny") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Deny"));
    await waitFor(() => expect(respondToPermissionAndWait).toHaveBeenCalledTimes(2));
    expect(respondToPermissionAndWait.mock.calls[1][2]).toEqual({
      behavior: "deny",
      selectedActionId: "provider-deny",
      message: "Denied by user",
    });
  });

  it("keeps unknown outcomes locked and offers a read-only check and session entry", async () => {
    const respondToPermissionAndWait = vi
      .fn()
      .mockRejectedValue(new PermissionOutcomeUnknownError());
    const check = vi.fn().mockResolvedValue(undefined);
    const onOpenDetails = vi.fn();
    const onOpenSession = vi.fn();
    mount(
      {
        respondToPermissionAndWait,
        permissionResponses: {
          check,
          remember: vi.fn(),
          subscribe: () => () => {},
          snapshot: () => undefined,
        },
      },
      permission,
      { onOpenDetails, onOpenSession },
    );
    fireEvent.click(screen.getByText("Allow once"));
    await screen.findByText("Check status");
    expect((screen.getByText("Allow once") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Allow once"));
    fireEvent.click(screen.getByText("Check status"));
    expect(check).toHaveBeenCalledWith("agent-1", "request-1");
    expect(respondToPermissionAndWait).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("View session"));
    expect(onOpenSession).toHaveBeenCalledOnce();
    expect(onOpenDetails).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("clears the old unknown-outcome message when a read-only check finds confirmation", async () => {
    const send = vi.fn().mockRejectedValue(new Error("response lost"));
    const operations = new PermissionResponses({
      send,
      definitive: () => false,
      check: async () => ({
        agentId: "agent-1",
        requestId: "request-1",
        resolution: { behavior: "allow" },
      }),
    });
    mount({
      permissionResponses: operations,
      respondToPermissionAndWait: (
        agentId: string,
        requestId: string,
        response: Parameters<DaemonClient["respondToPermissionAndWait"]>[2],
      ) => operations.submit(agentId, requestId, response, 60_000),
    });
    fireEvent.click(screen.getByText("Allow once"));
    await screen.findByText("Check status");
    fireEvent.click(screen.getByText("Check status"));
    await waitFor(() => expect(screen.queryByText("Check status")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByText("Allow once") as HTMLButtonElement).disabled).toBe(true);
    expect(send).toHaveBeenCalledOnce();
  });

  it("disables approval and question submission without a connected client", () => {
    const card = mount(null);
    expect((screen.getByText("Allow once") as HTMLButtonElement).disabled).toBe(true);
    card.unmount();
    mount(null, { ...permission, request: { ...permission.request, kind: "question" } });
    expect((screen.getByText("Answer question") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the exact command and working directory without transport IDs", () => {
    mount(null, {
      ...permission,
      request: {
        ...permission.request,
        name: "commandExecution",
        input: { command: "npm test -- login", cwd: "/repo", itemId: "internal-transport-id" },
      },
    });
    expect(JSON.parse(screen.getByTestId("tool-detail").textContent!)).toEqual({
      type: "shell",
      command: "npm test -- login",
      cwd: "/repo",
    });
  });

  it("retains unrecognized command arguments for permission review", () => {
    const input = { command: "npm test", cwd: "/repo", env: { TARGET: "production" } };
    mount(null, {
      ...permission,
      request: { ...permission.request, name: "commandExecution", input },
    });
    expect(JSON.parse(screen.getByTestId("tool-detail").textContent!).input).toEqual(input);
  });

  it("names a chat command request and shows its command and directory without transport IDs", () => {
    mount(
      null,
      {
        ...permission,
        request: {
          ...permission.request,
          name: "commandExecution",
          title: undefined,
          input: {
            command: "npm test",
            cwd: "/repo",
            threadId: "thread-1",
            turnId: "turn-1",
            itemId: "approval-item",
          },
        },
      },
      { panel: false },
    );
    expect(screen.getByText("Run command")).toBeTruthy();
    expect(screen.queryByText("commandExecution")).toBeNull();
    expect(JSON.parse(screen.getByTestId("tool-detail").textContent!)).toEqual({
      type: "shell",
      command: "npm test",
      cwd: "/repo",
    });
    expect(screen.getByTestId("permission-request-cwd").textContent).toBe("/repo");
  });

  it("explains a safety check that asks although the session skips approvals", async () => {
    await i18n.changeLanguage("zh-CN");
    const decisionReason = "This shell -c script runs rm and could not be checked";
    const note = "Claude Code 安全检查：在“跳过权限确认”模式下仍需你确认。";
    const command = "sudo bash -c 'rm -rf \"$s\"'";
    const request = {
      ...permission.request,
      provider: "claude",
      name: "Bash",
      title: undefined,
      input: { command },
    };
    const marked = {
      ...permission,
      request: { ...request, metadata: { decisionReason, bypassSafetyCheck: true } },
    };

    for (const options of [{ panel: false }, { panel: true }, { compact: true }]) {
      const card = mount(null, marked, options);
      expect(screen.getByText(decisionReason)).toBeTruthy();
      expect(screen.getByText(note)).toBeTruthy();
      expect(card.container.textContent).toContain(JSON.stringify(command));
      card.unmount();
    }

    mount(null, { ...permission, request: { ...request, metadata: { decisionReason } } });
    expect(screen.getByText(decisionReason)).toBeTruthy();
    expect(screen.queryByTestId("permission-request-safety-note")).toBeNull();
  });

  it("fills only the primary chat action and keeps the provider's action order", () => {
    mount(null, permission, { panel: false });
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Allow once", "Deny"]);
    expect(buttons[0].style.backgroundColor).toBe("rgb(24, 24, 27)");
    expect(buttons[1].style.backgroundColor).not.toBe("rgb(24, 24, 27)");
  });

  it("outlines other allow actions and leaves deny actions unframed, in the provider's order", () => {
    const actions = [
      { id: "accept", label: "Allow once", behavior: "allow", variant: "primary" },
      { id: "always", label: "Allow for session", behavior: "allow", variant: "secondary" },
      { id: "reject", label: "Deny", behavior: "deny", variant: "danger" },
    ] as const;
    const request = { ...permission, request: { ...permission.request, actions: [...actions] } };
    mount(null, request, { panel: false });
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Allow once",
      "Allow for session",
      "Deny",
    ]);
    expect(buttons[0].style.backgroundColor).toBe("rgb(24, 24, 27)");
    expect(buttons[1].style.borderTopColor).toBe("rgb(161, 161, 170)");
    expect(buttons[2].style.borderTopColor).toBe("rgba(0, 0, 0, 0)");
    for (const button of buttons.slice(1)) {
      expect(button.style.backgroundColor).not.toBe("rgb(24, 24, 27)");
    }
  });

  it("fills the primary action in the detail panel and no action on a compact card", () => {
    mount(null, permission, { panel: true });
    expect(screen.getAllByRole("button").map((button) => button.dataset.variant)).toEqual([
      "default",
      "ghost",
    ]);
    cleanup();

    mount(null, permission, { compact: true });
    expect(
      screen
        .getAllByRole("button")
        .slice(-2)
        .map((button) => button.dataset.variant),
    ).toEqual(["outline", "ghost"]);
  });

  it("keeps additional command arguments visible in the chat request", () => {
    const input = { command: "npm test", cwd: "/repo", env: { TARGET: "production" } };
    mount(
      null,
      { ...permission, request: { ...permission.request, name: "commandExecution", input } },
      { panel: false },
    );
    expect(JSON.parse(screen.getByTestId("tool-detail").textContent!)).toEqual({
      type: "unknown",
      input,
      output: null,
    });
    expect(screen.queryByTestId("permission-request-cwd")).toBeNull();
  });

  it("retains question answers and uses the bounded question response deadline", async () => {
    const respondToPermissionAndWait = vi.fn().mockResolvedValue({});
    mount(
      { respondToPermissionAndWait },
      { ...permission, request: { ...permission.request, kind: "question" } },
    );
    fireEvent.click(screen.getByText("Answer question"));
    await waitFor(() =>
      expect(respondToPermissionAndWait).toHaveBeenCalledWith(
        "agent-1",
        "request-1",
        { behavior: "allow", updatedInput: { answers: { choice: "yes" } } },
        5000,
        { kind: "question" },
      ),
    );
  });

  it("routes observed child approvals through ownerAgentId with requestingAgentId", async () => {
    const respondToPermissionAndWait = vi.fn().mockResolvedValue({});
    const remember = vi.fn();
    const childPermission = {
      key: "child-1:request-child",
      agentId: "child-1",
      request: {
        ...permission.request,
        id: "request-child",
        ownerAgentId: "root-1",
        requestingAgentId: "child-1",
      },
    };
    mount(
      {
        respondToPermissionAndWait,
        permissionResponses: {
          remember,
          subscribe: () => () => {},
          snapshot: () => undefined,
        },
      },
      childPermission,
    );
    fireEvent.click(screen.getByText("Allow once"));
    await waitFor(() =>
      expect(respondToPermissionAndWait).toHaveBeenCalledWith(
        "root-1",
        "request-child",
        { behavior: "allow", selectedActionId: "provider-allow-once" },
        undefined,
        { requestingAgentId: "child-1" },
      ),
    );
    expect(remember).toHaveBeenCalledWith("child-1", childPermission.request);
  });

  it("does not render a mismatched child request inside the root view and disables unknown owners", () => {
    const mismatched = mount(
      { respondToPermissionAndWait: vi.fn() },
      {
        key: "root-1:request-child",
        agentId: "root-1",
        request: {
          ...permission.request,
          id: "request-child",
          ownerAgentId: "root-1",
          requestingAgentId: "child-1",
        },
      },
    );
    expect(screen.queryByText("Allow once")).toBeNull();
    mismatched.unmount();

    mount(
      { respondToPermissionAndWait: vi.fn() },
      {
        key: "child-1:request-orphan",
        agentId: "child-1",
        request: {
          ...permission.request,
          id: "request-orphan",
          requestingAgentId: "child-1",
        },
      },
    );
    expect((screen.getByText("Allow once") as HTMLButtonElement).disabled).toBe(true);
  });
});
