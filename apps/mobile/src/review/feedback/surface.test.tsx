// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import { act, cleanup, configure, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ReviewDraftComment } from "../state";
import {
  createReviewFeedback,
  type FeedbackAttachment,
  type FeedbackRecipient,
  type ReviewFeedbackPorts,
} from "./index";
import { ReviewFeedbackAction } from "./surface";

configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  compact: { current: false },
  resolved: [] as { key: string; serverId: string; workspaceId: string }[],
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact.current,
}));
// The shared icon stub lacks the send icon.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Send: () => null,
}));
vi.mock("@/components/ui/menu", () => ({
  useMenuContext: () => ({ triggerRef: { current: null } }),
}));
vi.mock("@/components/ui/dropdown-menu", async () => {
  const ReactModule = await import("react");
  const Open = ReactModule.createContext(false);
  return {
    DropdownMenu: ({
      open,
      onOpenChange,
      children,
    }: {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      children: React.ReactNode;
    }) => (
      <Open.Provider value={open}>
        <button type="button" onClick={() => onOpenChange(false)}>
          dismiss menu
        </button>
        <button type="button" onClick={() => onOpenChange(true)}>
          report menu opened
        </button>
        {children}
      </Open.Provider>
    ),
    DropdownMenuContent: ({
      sheetTitle,
      children,
    }: {
      sheetTitle: string;
      children: React.ReactNode;
    }) =>
      ReactModule.useContext(Open) ? (
        <div role="menu" aria-label={sheetTitle}>
          {children}
        </div>
      ) : null,
    DropdownMenuItem: ({
      leading,
      onSelect,
      children,
    }: {
      leading: React.ReactNode;
      onSelect: () => void;
      children: React.ReactNode;
    }) => (
      <button type="button" role="menuitem" onClick={onSelect}>
        {leading}
        {children}
      </button>
    ),
  };
});
vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    tab,
    serverId,
    workspaceId,
    children,
  }: {
    tab: { key: string; target: { agentId: string } };
    serverId: string;
    workspaceId: string;
    children: (presentation: { label: string }) => React.ReactNode;
  }) => {
    h.resolved.push({ key: tab.key, serverId, workspaceId });
    return <>{children({ label: `Agent ${tab.target.agentId}` })}</>;
  },
}));
vi.mock("@/screens/workspace/workspace-tab-icon", () => ({
  WorkspaceTabIcon: ({ presentation }: { presentation: { label: string } }) => (
    <span data-testid="tab-icon" data-label={presentation.label} />
  ),
}));

function makeComment(id: string): ReviewDraftComment {
  return {
    id,
    body: id,
    filePath: "sample.ts",
    side: "new",
    lineNumber: 2,
    createdAt: "2026-10-09T00:00:00Z",
    updatedAt: "2026-10-09T00:00:00Z",
  };
}

function makeRecipient(agentId: string): FeedbackRecipient {
  return {
    agentId,
    tab: {
      key: `agent_${agentId}`,
      tabId: `agent_${agentId}`,
      kind: "agent",
      target: { kind: "agent", agentId },
    },
  };
}

function makeAttachment(comments: readonly ReviewDraftComment[]): FeedbackAttachment | null {
  if (!comments.length) return null;
  const line = {
    type: "add" as const,
    content: "const value = 1",
    oldLineNumber: null,
    newLineNumber: 2,
  };
  return {
    kind: "review",
    reviewDraftKey: "draft",
    commentCount: comments.length,
    attachment: {
      type: "review",
      mimeType: "application/paseo-review",
      cwd: "/workspace",
      mode: "uncommitted",
      baseRef: null,
      comments: comments.map((comment) => ({
        filePath: comment.filePath,
        side: comment.side,
        lineNumber: comment.lineNumber,
        body: comment.body,
        context: { hunkHeader: "@@ -1 +1 @@", targetLine: line, lines: [line] },
      })),
    },
  };
}

function feedback(input: {
  agents: string[];
  comments?: string[];
  connected?: boolean;
  attached?: boolean;
}) {
  let comments = (input.comments ?? ["first"]).map(makeComment);
  const recipients = input.agents.map(makeRecipient);
  const settle: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  const sends: string[] = [];
  const ports: ReviewFeedbackPorts = {
    read: () => ({
      comments,
      recipients,
      connected: input.connected ?? true,
      attachment: input.attached === false ? null : makeAttachment(comments),
    }),
    send: (recipient) => {
      sends.push(recipient.agentId);
      return new Promise<void>((resolve, reject) => settle.push({ resolve, reject }));
    },
    clearSent: (sent) => {
      comments = comments.filter((current) => !sent.some((prior) => prior.id === current.id));
    },
    failedMessage: () => "Failed to send feedback. Try again.",
  };
  return { model: createReviewFeedback(ports), sends, settle };
}

function Harness({
  model,
  ...props
}: {
  model: ReturnType<typeof createReviewFeedback>;
  enabled?: boolean;
  hasDiff?: boolean;
  workspaceId?: string | null;
  bottomOffset?: number;
}) {
  const state = useSyncExternalStore(model.subscribe, model.getState);
  return (
    <ReviewFeedbackAction
      enabled={props.enabled}
      hasDiff={props.hasDiff ?? true}
      model={model}
      state={state}
      serverId="local"
      workspaceId={"workspaceId" in props ? props.workspaceId : "ws-1"}
      bottomOffset={props.bottomOffset ?? 0}
    />
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.compact.current = false;
  h.resolved.length = 0;
});

afterEach(cleanup);

describe("ReviewFeedbackAction", () => {
  it("renders nothing when feedback is disabled or there is no diff", () => {
    const { model } = feedback({ agents: ["one"] });
    expect(render(<Harness model={model} enabled={false} />).container.textContent).toBe("");
    cleanup();
    expect(render(<Harness model={model} hasDiff={false} />).container.textContent).toBe("");
  });

  it("offers nothing to send until there is a draft comment", () => {
    const { model } = feedback({ agents: ["one"], comments: [] });
    const { queryByRole } = render(<Harness model={model} />);
    expect(queryByRole("button", { name: /feedback/ })).toBeNull();
    expect(queryByRole("alert")).toBeNull();
  });

  it("sends straight to the only agent and confirms who received it", async () => {
    const { model, sends, settle } = feedback({ agents: ["one"], comments: ["first", "second"] });
    const { getByLabelText, findByLabelText, findByRole, queryByRole } = render(
      <Harness model={model} />,
    );

    fireEvent.click(getByLabelText("Send feedback (2)"));
    const sending = await findByLabelText("Sending feedback (2)");
    expect(sending.getAttribute("aria-disabled")).toBe("true");
    expect(sends).toEqual(["one"]);
    expect(queryByRole("menu")).toBeNull();

    await act(async () => settle[0]!.resolve());
    expect((await findByRole("alert")).textContent).toBe("Feedback sent to Agent one");
    expect(h.resolved.at(-1)).toEqual({ key: "agent_one", serverId: "local", workspaceId: "ws-1" });
    // The sent comments are gone, so there is nothing left to send.
    expect(queryByRole("button", { name: /feedback/ })).toBeNull();
  });

  it("asks which agent should receive feedback when several are open", async () => {
    const { model, sends } = feedback({ agents: ["one", "two"] });
    const { getByLabelText, findByRole, getAllByRole, getAllByTestId } = render(
      <Harness model={model} />,
    );

    fireEvent.click(getByLabelText("Send feedback (1)"));
    expect((await findByRole("menu")).getAttribute("aria-label")).toBe("Choose an agent");
    expect(getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Agent one",
      "Agent two",
    ]);
    expect(getAllByTestId("tab-icon").map((icon) => icon.dataset.label)).toEqual([
      "Agent one",
      "Agent two",
    ]);
    expect(sends).toEqual([]);

    await act(async () => {
      fireEvent.click(getAllByRole("menuitem")[1]!);
    });
    expect(sends).toEqual(["two"]);
  });

  it("closes the chooser when the menu is dismissed, ignoring open reports", async () => {
    const { model, sends } = feedback({ agents: ["one", "two"] });
    const { getByLabelText, getByText, findByRole, queryByRole } = render(
      <Harness model={model} />,
    );

    fireEvent.click(getByLabelText("Send feedback (1)"));
    await findByRole("menu");
    fireEvent.click(getByText("report menu opened"));
    expect(queryByRole("menu")).not.toBeNull();
    fireEvent.click(getByText("dismiss menu"));
    expect(queryByRole("menu")).toBeNull();
    expect(sends).toEqual([]);
  });

  it("shows why sending failed and lets the reviewer retry", async () => {
    const { model, sends, settle } = feedback({ agents: ["one"] });
    const { getByLabelText, findByRole } = render(<Harness model={model} />);

    fireEvent.click(getByLabelText("Send feedback (1)"));
    await act(async () => settle[0]!.reject(new Error("Host rejected feedback")));
    expect((await findByRole("alert")).textContent).toBe("Host rejected feedback");

    const retry = getByLabelText("Send feedback (1)");
    expect(retry.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(retry);
    expect(sends).toEqual(["one", "one"]);
  });

  it.each<[Parameters<typeof feedback>[0], string]>([
    [{ agents: [] }, "Open an agent tab in this workspace to send feedback."],
    [{ agents: ["one"], connected: false }, "Connect to the host to send feedback."],
    [{ agents: ["one"], attached: false }, "Saved comments no longer match this diff."],
  ])("explains why feedback cannot be sent %#", (input, message) => {
    const { model, sends } = feedback(input);
    const { getByRole, getByLabelText } = render(<Harness model={model} />);

    expect(getByRole("alert").textContent).toBe(message);
    const count = input.attached === false ? 0 : 1;
    const trigger = getByLabelText(`Send feedback (${count})`);
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(trigger);
    expect(sends).toEqual([]);
  });

  it("uses a floating button on compact layouts and lifts it above the given offset", async () => {
    h.compact.current = true;
    const { model, sends } = feedback({ agents: ["one"] });
    const { getByLabelText } = render(<Harness model={model} bottomOffset={40} />);

    const trigger = getByLabelText("Send feedback (1)");
    expect(trigger.textContent).toBe("Send feedback (1)");
    const lifted = Number.parseFloat(trigger.style.bottom);
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(sends).toEqual(["one"]);

    cleanup();
    const flush = render(<Harness model={feedback({ agents: ["one"] }).model} />);
    const resting = Number.parseFloat(flush.getByLabelText("Send feedback (1)").style.bottom);
    expect(lifted - resting).toBe(40);
  });

  it("resolves recipients without a workspace id when the review has none", async () => {
    const { model, settle } = feedback({ agents: ["one"] });
    const { getByLabelText, findByRole } = render(<Harness model={model} workspaceId={null} />);

    fireEvent.click(getByLabelText("Send feedback (1)"));
    await act(async () => settle[0]!.resolve());
    await findByRole("alert");
    expect(h.resolved.at(-1)).toEqual({ key: "agent_one", serverId: "local", workspaceId: "" });
  });
});
