// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { WorkspaceRenameModal } from "./workspace-rename-modal";

const mocks = vi.hoisted(() => ({
  client: null as null | { setWorkspaceTitle: ReturnType<typeof vi.fn> },
  props: null as null | {
    initialValue: string;
    placeholder?: string;
    testID?: string;
    onSubmit: (value: string) => Promise<void>;
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => mocks.client }),
}));
// The dialog has its own tests; this one checks what the workspace rename sends.
vi.mock("@/components/rename-modal", () => ({
  AdaptiveRenameModal: (props: NonNullable<typeof mocks.props>) => {
    mocks.props = props;
    return null;
  },
}));

let queryClient: QueryClient;

function renderModal(title: string | null = "Readable title") {
  render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceRenameModal
        visible
        workspace={{ serverId: "host-a", workspaceId: "ws-1", name: "feature/x", title }}
        onClose={() => {}}
        testID="rename"
      />
    </QueryClientProvider>,
  );
  if (!mocks.props) throw new Error("The rename dialog never rendered");
  return mocks.props;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  mocks.client = { setWorkspaceTitle: vi.fn(async () => {}) };
  mocks.props = null;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("WorkspaceRenameModal", () => {
  it("starts from the workspace title, or its name when it has none", () => {
    expect(renderModal().initialValue).toBe("Readable title");
    cleanup();
    const untitled = renderModal(null);
    expect(untitled.initialValue).toBe("feature/x");
    expect(untitled.placeholder).toBe("feature/x");
    expect(untitled.testID).toBe("rename");
  });

  it("sends the trimmed title, and clears it for a blank one", async () => {
    const props = renderModal();

    await act(() => props.onSubmit("  Shipping  "));
    await act(() => mocks.props!.onSubmit(""));

    expect(mocks.client?.setWorkspaceTitle.mock.calls).toEqual([
      ["ws-1", "Shipping"],
      ["ws-1", null],
    ]);
  });

  it("fails with a message when the host is not connected", async () => {
    mocks.client = null;
    const props = renderModal();

    await expect(act(() => props.onSubmit("Shipping"))).rejects.toThrow(
      i18n.t("sidebar.workspace.toasts.hostDisconnected"),
    );
  });
});
