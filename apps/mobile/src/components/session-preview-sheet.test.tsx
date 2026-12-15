/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FetchProviderSessionPreviewEntry } from "@ait/client/internal/daemon-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionPreviewSheet } from "@/components/session-preview-sheet";
import { queryClient as appQueryClient } from "@/data/query-client";

const { theme, hostSnapshot } = vi.hoisted(() => ({
  hostSnapshot: { clientGeneration: 1, connectionEpoch: 1 },
  theme: {
    spacing: { 1: 4, 1.5: 6, 2: 8, 2.5: 10, 3: 12, 4: 16, 6: 24, 8: 32 },
    borderWidth: { 1: 1 },
    borderRadius: { md: 6, lg: 8, full: 9999 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontWeight: { normal: "400", medium: "500", semibold: "600" },
    fontFamily: { mono: "monospace" },
    iconSize: { sm: 14, md: 16, lg: 24 },
    shadow: {
      sm: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowRadius: 4,
        elevation: 2,
      },
      md: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 4 },
        shadowRadius: 8,
        elevation: 8,
      },
      lg: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 12 },
        shadowRadius: 24,
        elevation: 8,
      },
    },
    opacity: { 50: 0.5 },
    colors: {
      foreground: "#fff",
      foregroundMuted: "#aaa",
      surface0: "#000",
      surface1: "#111",
      surface2: "#222",
      surface3: "#333",
      border: "#444",
      borderAccent: "#555",
      interactionHighlight: "rgba(255,255,255,0.08)",
      statusDanger: "#f87171",
      palette: { red: { 300: "#f87171" } },
    },
  },
}));

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
  useUnistyles: () => ({ theme }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => hostSnapshot,
}));

vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) =>
    React.createElement("span", { "data-testid": "markdown" }, text),
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    footer,
    testID,
  }: {
    visible: boolean;
    children?: React.ReactNode;
    footer?: React.ReactNode;
    testID?: string;
  }) => (visible ? React.createElement("div", { "data-testid": testID }, children, footer) : null),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
    disabled,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
    disabled?: boolean;
  }) =>
    React.createElement("button", { "data-testid": testID, onClick: onPress, disabled }, children),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "preview-loading" }),
}));

vi.mock("lucide-react-native", () => ({
  ChevronRight: () => React.createElement("span", { "data-icon": "ChevronRight" }),
  ChevronUp: () => React.createElement("span", { "data-icon": "ChevronUp" }),
  Eye: () => React.createElement("span", { "data-icon": "Eye" }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/utils/time", () => ({
  formatTimeAgo: () => "just now",
}));

const entry = {
  providerId: "deepseek-harness",
  providerLabel: "DeepSeek Harness",
  providerHandleId: "native-session",
  cwd: "/repo/paseo",
  title: "Native conversation",
  firstPromptPreview: null,
  lastPromptPreview: null,
  lastActivityAt: "2026-11-11T10:00:00.000Z",
};

function message(key: string, text: string): FetchProviderSessionPreviewEntry {
  return {
    key,
    timestamp: "2026-11-11T10:00:00.000Z",
    item: { type: "user_message", text },
  };
}

// The host returns newest-first pages whose entries are also newest-first.
const newestPage = {
  providerId: entry.providerId,
  providerHandleId: entry.providerHandleId,
  cwd: entry.cwd,
  title: "Native conversation",
  lastActivityAt: entry.lastActivityAt,
  active: false,
  entries: [message("m4", "message 4"), message("m3", "message 3")],
  olderCursor: "cursor-older",
  hasOlder: true,
};
const olderPage = {
  ...newestPage,
  entries: [message("m2", "message 2"), message("m1", "message 1")],
  olderCursor: null,
  hasOlder: false,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  hostSnapshot.clientGeneration = 1;
  hostSnapshot.connectionEpoch = 1;
});

describe("SessionPreviewSheet pagination", () => {
  it("renders older pages before newer ones with stable keys after loading older", async () => {
    const fetchProviderSessionPreview = vi
      .fn()
      .mockResolvedValueOnce(newestPage)
      .mockResolvedValueOnce(olderPage);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(SessionPreviewSheet, {
          visible: true,
          client: { fetchProviderSessionPreview },
          serverId: "server-1",
          entry,
          onClose: vi.fn(),
        }),
      ),
    );

    await waitFor(() => expect(screen.getByText("message 4")).toBeTruthy());
    expect(screen.queryByText("message 1")).toBeNull();

    fireEvent.click(screen.getByTestId("session-preview-load-older"));
    await waitFor(() => expect(screen.getByText("message 1")).toBeTruthy());

    // The accumulated window must read oldest-first: m1, m2 (older page) then m3, m4.
    const rendered = screen.getAllByText(/^message \d$/).map((node) => node.textContent);
    expect(rendered).toEqual(["message 1", "message 2", "message 3", "message 4"]);

    // Stable native keys survive pagination; the older page echoes the same cursor identity.
    expect(fetchProviderSessionPreview).toHaveBeenCalledTimes(2);
    expect(fetchProviderSessionPreview.mock.calls[1][0]).toMatchObject({
      providerId: "deepseek-harness",
      providerHandleId: "native-session",
      cwd: "/repo/paseo",
      cursor: "cursor-older",
    });
    expect(screen.getByTestId("session-preview-user-m1")).toBeTruthy();
    expect(screen.getByTestId("session-preview-user-m4")).toBeTruthy();
    expect(screen.queryByTestId("session-preview-load-older")).toBeNull();
    queryClient.clear();
  });

  it("ignores a late preview after the same Host client reconnects", async () => {
    let resolveOld!: (value: typeof newestPage) => void;
    const staleReply = new Promise<typeof newestPage>((resolve) => {
      resolveOld = resolve;
    });
    const fetchProviderSessionPreview = vi
      .fn()
      .mockReturnValueOnce(staleReply)
      .mockResolvedValueOnce({
        ...olderPage,
        entries: [message("fresh", "fresh connection")],
      });
    const client = { fetchProviderSessionPreview };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = () =>
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(SessionPreviewSheet, {
          visible: true,
          client,
          serverId: "server-1",
          entry,
          onClose: vi.fn(),
        }),
      );
    try {
      const rendered = render(view());
      await waitFor(() => expect(fetchProviderSessionPreview).toHaveBeenCalledTimes(1));
      hostSnapshot.connectionEpoch = 2;
      rendered.rerender(view());
      await waitFor(() => expect(screen.getByText("fresh connection")).toBeTruthy());
      await act(async () => {
        resolveOld({
          ...newestPage,
          entries: [message("stale", "stale connection")],
        });
      });
      expect(screen.queryByText("stale connection")).toBeNull();
      expect(screen.getByText("fresh connection")).toBeTruthy();
      expect(fetchProviderSessionPreview).toHaveBeenCalledTimes(2);
    } finally {
      queryClient.clear();
    }
  });

  it("reopens with a fresh first page under production cache defaults", async () => {
    const fetchProviderSessionPreview = vi
      .fn()
      .mockResolvedValueOnce(newestPage)
      .mockResolvedValueOnce(olderPage)
      .mockResolvedValueOnce({
        ...newestPage,
        entries: [message("m5", "message 5")],
        olderCursor: "fresh-cut-older",
      });
    const client = { fetchProviderSessionPreview };
    const queryClient = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
    const view = (visible: boolean) =>
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(SessionPreviewSheet, {
          visible,
          client,
          serverId: "server-1",
          entry,
          onClose: vi.fn(),
        }),
      );
    try {
      const rendered = render(view(true));
      await waitFor(() => expect(screen.getByText("message 4")).toBeTruthy());
      fireEvent.click(screen.getByTestId("session-preview-load-older"));
      await waitFor(() => expect(screen.getByText("message 1")).toBeTruthy());
      rendered.rerender(view(false));
      expect(screen.queryByTestId("session-preview-sheet")).toBeNull();
      rendered.rerender(view(true));
      await waitFor(() => expect(screen.getByText("message 5")).toBeTruthy());
      expect(screen.queryByText("message 1")).toBeNull();
      expect(screen.queryByText("message 4")).toBeNull();
      expect(fetchProviderSessionPreview).toHaveBeenCalledTimes(3);
      expect(fetchProviderSessionPreview.mock.calls[2][0]).not.toHaveProperty("cursor");
    } finally {
      queryClient.clear();
    }
  });
});

describe("SessionPreviewSheet user messages", () => {
  it("renders the prompt as Markdown beside an expandable context block", async () => {
    const reminder =
      "<system-reminder>\nYou are in a worktree.\n</system-reminder>\nFix **the test**";
    const fetchProviderSessionPreview = vi.fn().mockResolvedValueOnce({
      ...olderPage,
      entries: [message("m1", reminder)],
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(SessionPreviewSheet, {
          visible: true,
          client: { fetchProviderSessionPreview },
          serverId: "server-1",
          entry,
          onClose: vi.fn(),
        }),
      ),
    );

    expect((await screen.findByTestId("markdown")).textContent).toBe("Fix **the test**");
    expect(screen.getByText("system-reminder")).toBeTruthy();
    expect(screen.queryByText("You are in a worktree.")).toBeNull();

    fireEvent.click(screen.getByTestId("user-message-tag-toggle"));
    expect(screen.getByTestId("user-message-tag-body").textContent).toBe("You are in a worktree.");
  });
});

describe("SessionPreviewSheet timeline items", () => {
  type PreviewClient = NonNullable<React.ComponentProps<typeof SessionPreviewSheet>["client"]>;

  function renderSheet(fetchProviderSessionPreview: PreviewClient["fetchProviderSessionPreview"]) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(SessionPreviewSheet, {
          visible: true,
          client: { fetchProviderSessionPreview },
          serverId: "server-1",
          entry,
          onClose: vi.fn(),
        }),
      ),
    );
  }

  function item(key: string, value: unknown): FetchProviderSessionPreviewEntry {
    return {
      key,
      timestamp: "2026-11-11T10:00:00.000Z",
      item: value,
    } as FetchProviderSessionPreviewEntry;
  }

  it("renders each kind of history item read-only, oldest first", async () => {
    const toolCall = (name: string, status: string) => ({ type: "tool_call", name, status });
    const fetchProviderSessionPreview = vi.fn().mockResolvedValueOnce({
      ...olderPage,
      entries: [
        item("k9", { type: "something_new" }),
        item("k8", { type: "compaction" }),
        item("k7", { type: "notification", message: "Agent finished" }),
        item("k6", { type: "error", message: "Rate limited" }),
        item("k5", {
          type: "todo",
          items: [
            { id: "t1", text: "Write tests", completed: true },
            { text: "Ship", completed: false },
          ],
        }),
        item("k4d", toolCall("deploy", "completed")),
        item("k4c", toolCall("build", "running")),
        item("k4b", toolCall("lint", "canceled")),
        item("k4a", toolCall("shell", "failed")),
        item("k3", { type: "reasoning", text: "Thinking it through" }),
        item("k2", { type: "assistant_message", text: "Here is the plan" }),
        item("k1", { type: "user_message", text: "Plan the work" }),
      ],
    });
    renderSheet(fetchProviderSessionPreview);

    await waitFor(() => expect(screen.getByText("Plan the work")).toBeTruthy());
    expect(screen.queryByTestId("session-preview-active-notice")).toBeNull();
    expect(screen.getByTestId("session-preview-user-k1").textContent).toContain(
      "importSession.sessionPreview.you",
    );
    expect(screen.getByTestId("session-preview-assistant-k2").textContent).toBe(
      "importSession.sessionPreview.assistantHere is the plan",
    );
    expect(screen.getByText("Thinking it through")).toBeTruthy();

    const toolStatus = (name: string) => screen.getByText(name).parentElement?.textContent;
    expect(toolStatus("shell")).toBe("shellimportSession.sessionPreview.toolFailed");
    expect(toolStatus("lint")).toBe("lintimportSession.sessionPreview.toolCanceled");
    expect(toolStatus("build")).toBe("buildimportSession.sessionPreview.toolRunning");
    expect(toolStatus("deploy")).toBe("deployimportSession.sessionPreview.toolCompleted");

    expect(screen.getByText(/Write tests/).textContent).toBe("• Write tests");
    expect(screen.getByText(/Ship/).textContent).toBe("◦ Ship");
    expect(screen.getByText("Rate limited")).toBeTruthy();
    expect(screen.getByText("Agent finished")).toBeTruthy();
    expect(screen.getByText("importSession.sessionPreview.compacted")).toBeTruthy();

    const sheet = screen.getByTestId("session-preview-sheet").textContent ?? "";
    expect(sheet.indexOf("Plan the work")).toBeLessThan(sheet.indexOf("Here is the plan"));
    expect(sheet.indexOf("Rate limited")).toBeLessThan(sheet.indexOf("Agent finished"));
  });

  it("notes when the previewed native session is still active", async () => {
    const fetchProviderSessionPreview = vi.fn().mockResolvedValueOnce({
      ...olderPage,
      active: true,
    });
    renderSheet(fetchProviderSessionPreview);
    await waitFor(() => expect(screen.getByTestId("session-preview-active-notice")).toBeTruthy());
    expect(screen.getByTestId("session-preview-active-notice").textContent).toBe(
      "importSession.sessionPreview.activeNotice",
    );
  });

  it("reports a failed read and loads the preview again on retry", async () => {
    const fetchProviderSessionPreview = vi
      .fn()
      .mockRejectedValueOnce(new Error("host unreachable"))
      .mockResolvedValueOnce(olderPage);
    renderSheet(fetchProviderSessionPreview);

    expect(screen.getByTestId("session-preview-loading")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("session-preview-error")).toBeTruthy());
    expect(screen.getByTestId("session-preview-error").textContent).toContain(
      "importSession.sessionPreview.failed",
    );
    expect(screen.queryByTestId("session-preview-loading")).toBeNull();

    fireEvent.click(screen.getByTestId("session-preview-retry"));
    await waitFor(() => expect(screen.getByText("message 1")).toBeTruthy());
    expect(screen.queryByTestId("session-preview-error")).toBeNull();
    expect(fetchProviderSessionPreview).toHaveBeenCalledTimes(2);
  });
});
