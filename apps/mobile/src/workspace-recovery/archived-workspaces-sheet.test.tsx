// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArchivedWorkspacesSheet } from "./archived-workspaces-sheet";

const h = vi.hoisted(() => ({
  client: {
    current: null as null | {
      listArchivedWorkspaces: ReturnType<typeof vi.fn>;
      restoreWorkspace: ReturnType<typeof vi.fn>;
    },
  },
  connected: { current: true },
  serverInfo: { current: null as null | { features?: { workspaceRecoveryList?: boolean } } },
  push: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => h.client.current,
  useHostRuntimeIsConnected: () => h.connected.current,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (store: unknown) => unknown) =>
    selector({
      sessions: {
        local: { serverInfo: h.serverInfo.current },
        remote: { serverInfo: h.serverInfo.current },
      },
    }),
}));
vi.mock("expo-router", () => ({ router: { push: h.push } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/utils/time", () => ({ formatTimeAgo: () => "2d ago" }));
vi.mock("@/utils/error-messages", () => ({
  toErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    testID,
  }: {
    visible: boolean;
    children: React.ReactNode;
    testID?: string;
  }) => (visible ? <div data-testid={testID}>{children}</div> : null),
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
    <button type="button" disabled={disabled} data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span /> }));

const archived = {
  workspaceId: "ws-1",
  workspaceName: "Feature branch",
  projectId: "repo",
  projectName: "Repo",
  archivedAt: "2026-09-22T11:00:00.000Z",
  action: "restore",
  branch: "feature",
};

let queryClient: QueryClient;

function sheet(serverId = "local", visible = true, onClose = vi.fn()) {
  return (
    <QueryClientProvider client={queryClient}>
      <ArchivedWorkspacesSheet visible={visible} serverId={serverId} onClose={onClose} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient = new QueryClient();
  h.client.current = {
    listArchivedWorkspaces: vi.fn(async () => [archived]),
    restoreWorkspace: vi.fn(async () => {}),
  };
  h.connected.current = true;
  h.serverInfo.current = { features: { workspaceRecoveryList: true } };
  h.push.mockClear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("ArchivedWorkspacesSheet", () => {
  it("lists archived workspaces and restores one, then opens it", async () => {
    render(sheet());
    expect(await screen.findByTestId("archived-workspace-ws-1")).toBeTruthy();
    expect(h.client.current!.listArchivedWorkspaces).toHaveBeenCalledExactlyOnceWith(50);

    fireEvent.click(screen.getByTestId("archived-workspace-restore-ws-1"));

    await waitFor(() =>
      expect(h.client.current!.restoreWorkspace).toHaveBeenCalledExactlyOnceWith("ws-1"),
    );
    expect(h.push).toHaveBeenCalledWith("/h/local/workspace/ws-1");
  });

  it.each(["local", "remote"])(
    "isolates a pending restore when reopening on %s",
    async (nextHost) => {
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const first = h.client.current!;
      first.restoreWorkspace.mockReturnValueOnce(pending);
      const onClose = vi.fn();
      const { rerender } = render(sheet("local", true, onClose));
      const button = "archived-workspace-restore-ws-1";
      fireEvent.click(await screen.findByTestId(button));
      await waitFor(() => expect(first.restoreWorkspace).toHaveBeenCalledWith("ws-1"));
      rerender(sheet("local", false, onClose));
      h.client.current = { ...first, restoreWorkspace: vi.fn() };
      rerender(sheet(nextHost, true, onClose));
      expect((await screen.findByTestId(button)).hasAttribute("disabled")).toBe(false);
      const invalidate = vi.spyOn(queryClient, "invalidateQueries");
      finish();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(invalidate).toHaveBeenCalledExactlyOnceWith({
        queryKey: ["archivedWorkspaces", "local"],
      });
      expect(onClose).not.toHaveBeenCalled();
      expect(h.push).not.toHaveBeenCalled();
    },
  );

  it("asks for a host upgrade when the host cannot list archived workspaces", async () => {
    h.serverInfo.current = { features: {} };
    render(sheet());
    expect(await screen.findByText("workspace.archivedList.needsHostUpgrade")).toBeTruthy();
    expect(h.client.current!.listArchivedWorkspaces).not.toHaveBeenCalled();
  });

  it("shows an empty state when nothing is archived", async () => {
    h.client.current!.listArchivedWorkspaces.mockResolvedValueOnce([]);
    render(sheet());
    expect(await screen.findByTestId("archived-workspaces-empty")).toBeTruthy();
  });

  it("keeps the list and explains a failed restore", async () => {
    h.client.current!.restoreWorkspace.mockRejectedValueOnce(new Error("branch is gone"));
    const { rerender } = render(sheet());
    await screen.findByTestId("archived-workspace-ws-1");

    fireEvent.click(screen.getByTestId("archived-workspace-restore-ws-1"));

    expect((await screen.findByTestId("archived-workspaces-restore-error")).textContent).toBe(
      "branch is gone",
    );
    expect(screen.getByTestId("archived-workspace-ws-1")).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();

    rerender(sheet("remote"));
    await screen.findByTestId("archived-workspace-ws-1");
    expect(screen.queryByTestId("archived-workspaces-restore-error")).toBeNull();
  });
});
