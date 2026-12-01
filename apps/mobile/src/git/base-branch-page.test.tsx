// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { BaseBranchPage } from "./base-branch-page";
import type { GitControlBase } from "./control";

const runtime = vi.hoisted(() => ({
  connected: true,
  client: null as Record<string, unknown> | null,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/components/ui/menu", () => ({
  MenuSeparator: () => <hr />,
  MenuHint: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <p data-testid={testID}>{children}</p>
  ),
  MenuItem: ({
    children,
    selected,
    onSelect,
    testID,
  }: {
    children: ReactNode;
    selected?: boolean;
    onSelect: () => void;
    testID: string;
  }) => (
    <button data-testid={testID} aria-checked={Boolean(selected)} onClick={onSelect}>
      {children}
    </button>
  ),
  MenuTextField: ({
    onChangeText,
    placeholder,
    testID,
  }: {
    onChangeText: (text: string) => void;
    placeholder: string;
    testID: string;
  }) => (
    <input
      data-testid={testID}
      placeholder={placeholder}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

type Suggestions = (options: { cwd: string; query?: string; limit?: number }) => Promise<{
  branches: string[];
  error: string | null;
}>;

function renderPage(getBranchSuggestions: Suggestions, overrides: Partial<GitControlBase> = {}) {
  runtime.client = { getBranchSuggestions };
  const base: GitControlBase = {
    label: "Base branch",
    selected: "main",
    serverId: "server-1",
    cwd: "/repo",
    onSelect: vi.fn(),
    ...overrides,
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BaseBranchPage base={base} />
    </QueryClientProvider>,
  );
  return base;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  runtime.connected = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BaseBranchPage", () => {
  it("lists the host's branches with the current base checked", async () => {
    const suggestions = vi.fn<Suggestions>(async () => ({
      branches: ["main", "develop"],
      error: null,
    }));
    renderPage(suggestions);

    expect(screen.getByTestId("changes-base-branch-status").textContent).toBe(
      "Loading branches...",
    );
    const develop = await screen.findByTestId("changes-base-branch-develop");
    expect(develop.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("changes-base-branch-main").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.queryByTestId("changes-base-branch-status")).toBeNull();
    expect(suggestions).toHaveBeenCalledWith({ cwd: "/repo", limit: 30 });
  });

  it("hands the chosen branch to the control", async () => {
    const base = renderPage(async () => ({ branches: ["main", "develop"], error: null }));

    fireEvent.click(await screen.findByTestId("changes-base-branch-develop"));

    expect(base.onSelect).toHaveBeenCalledWith("develop");
  });

  it("asks the host to filter by the typed text", async () => {
    const suggestions = vi.fn<Suggestions>(async ({ query }) => ({
      branches: query ? ["release/2.0"] : ["main"],
      error: null,
    }));
    renderPage(suggestions);
    await screen.findByTestId("changes-base-branch-main");

    fireEvent.change(screen.getByTestId("changes-base-branch-filter"), {
      target: { value: " rel " },
    });

    await screen.findByTestId("changes-base-branch-release/2.0");
    expect(suggestions).toHaveBeenLastCalledWith({ cwd: "/repo", limit: 30, query: "rel" });
    await waitFor(() => expect(screen.queryByTestId("changes-base-branch-main")).toBeNull());
  });

  it("says so when nothing matches", async () => {
    renderPage(async () => ({ branches: [], error: null }));

    await waitFor(() =>
      expect(screen.getByTestId("changes-base-branch-status").textContent).toBe(
        "No branches found.",
      ),
    );
  });

  it("reports a host that cannot list branches", async () => {
    renderPage(async () => ({ branches: [], error: "not a git repository" }));

    await waitFor(() =>
      expect(screen.getByTestId("changes-base-branch-status").textContent).toBe(
        "Couldn't load branches",
      ),
    );
  });

  it("does not ask a disconnected host, and says the list is unavailable", () => {
    runtime.connected = false;
    const suggestions = vi.fn<Suggestions>(async () => ({ branches: [], error: null }));
    renderPage(suggestions);

    expect(suggestions).not.toHaveBeenCalled();
    expect(screen.getByTestId("changes-base-branch-status").textContent).toBe(
      "Couldn't load branches",
    );
  });
});
