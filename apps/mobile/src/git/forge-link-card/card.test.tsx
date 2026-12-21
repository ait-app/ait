// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForgeSearchItem } from "@ait/protocol/messages";
import { ForgeLinkCard } from "./card";

const harness = vi.hoisted(() => ({
  search: { data: undefined as { items: unknown[] } | undefined, isFetching: false },
  inputs: [] as Record<string, unknown>[],
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ id: "client" }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/git/use-forge-search-query", () => ({
  useForgeSearchQuery: (input: Record<string, unknown>) => {
    harness.inputs.push(input);
    return harness.search;
  },
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Image: ({ source, onError }: { source: { uri: string }; onError: () => void }) => (
      <img alt="" data-testid="forge-link-card-avatar" src={source.uri} onError={onError} />
    ),
  };
});

// The fixture theme's pill tones, as jsdom reports them.
const TONE = {
  muted: "rgb(102, 102, 102)",
  danger: "rgb(185, 28, 28)",
};

function item(overrides: Partial<ForgeSearchItem> = {}): ForgeSearchItem {
  return {
    kind: "change_request",
    forge: "github",
    number: 795,
    title: "Show questionnaires one step at a time",
    url: "https://github.com/acme/app/pull/795",
    state: "open",
    body: null,
    labels: [],
    projectPath: "acme/app",
    ...overrides,
  };
}

function renderCard(forgeRef: React.ComponentProps<typeof ForgeLinkCard>["forgeRef"]) {
  return render(<ForgeLinkCard serverId="server-1" cwd="/repo" forgeRef={forgeRef} />);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.search = { data: undefined, isFetching: false };
  harness.inputs.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ForgeLinkCard", () => {
  it("searches every state of the linked number in the workspace repository", () => {
    renderCard({ kind: "issue", number: 12 });

    expect(harness.inputs.at(-1)).toMatchObject({
      serverId: "server-1",
      cwd: "/repo",
      query: "12",
      kinds: ["issue"],
      state: "all",
      enabled: true,
    });
  });

  it("shows a skeleton while searching and a notice when nothing matches", () => {
    harness.search = { data: undefined, isFetching: true };
    const { rerender } = renderCard({ kind: "change_request", number: 795 });
    expect(screen.getByTestId("forge-link-card-loading")).toBeTruthy();

    harness.search = { data: { items: [item({ number: 1 })] }, isFetching: false };
    rerender(
      <ForgeLinkCard
        serverId="server-1"
        cwd="/repo"
        forgeRef={{ kind: "change_request", number: 795 }}
      />,
    );
    expect(screen.getByTestId("forge-link-card-unavailable").textContent).toBe(
      "workspace.git.linkCard.unavailable",
    );
  });

  it("describes an open change request with its author, size, and state", () => {
    harness.search = {
      data: {
        items: [
          item({
            author: "octocat",
            authorAvatarUrl: "https://avatars.example/octocat.png",
            updatedAt: new Date(Date.now() - 60_000).toISOString(),
            additions: 12,
            deletions: 3,
            changedFiles: 4,
          }),
        ],
      },
      isFetching: false,
    };
    renderCard({ kind: "change_request", number: 795 });

    expect(screen.getByTestId("forge-link-card-title").textContent).toBe(
      "Show questionnaires one step at a time",
    );
    expect(screen.getByTestId("forge-link-card-reference").textContent).toBe("acme/app #795");
    expect(screen.getByTestId("forge-link-card-author").textContent).toBe("octocat");
    expect(screen.getByTestId("forge-link-card-diff")).toBeTruthy();
    expect(screen.getByText('workspace.git.linkCard.files {"count":4}')).toBeTruthy();
    expect(screen.getAllByText("·")).toHaveLength(3);
    expect(screen.getByTestId("forge-link-card-state-open").textContent).toContain(
      "workspace.git.pr.states.open",
    );
  });

  it("falls back to the author's initial when the avatar cannot load", () => {
    harness.search = {
      data: { items: [item({ author: "octocat", authorAvatarUrl: "https://avatars.example/x" })] },
      isFetching: false,
    };
    renderCard({ kind: "change_request", number: 795 });

    fireEvent.error(screen.getByTestId("forge-link-card-avatar"));

    expect(screen.queryByTestId("forge-link-card-avatar")).toBeNull();
    expect(screen.getByText("O")).toBeTruthy();
  });

  it("omits the details row when the forge lists no author, date, or size", () => {
    harness.search = {
      data: { items: [item({ state: "merged" })] },
      isFetching: false,
    };
    renderCard({ kind: "change_request", number: 795 });

    expect(screen.queryByTestId("forge-link-card-author")).toBeNull();
    expect(screen.queryByTestId("forge-link-card-diff")).toBeNull();
    expect(screen.queryByText(/workspace\.git\.linkCard\.files/)).toBeNull();
    expect(screen.queryAllByText("·")).toHaveLength(0);
    expect(screen.getByTestId("forge-link-card-state-merged").textContent).toContain(
      "workspace.git.pr.states.merged",
    );
  });

  it.each([
    ["change_request", "closed"],
    ["change_request", "draft"],
    ["issue", "open"],
    ["issue", "closed"],
  ] as const)("labels a %s that is %s", (kind, state) => {
    const reported =
      state === "draft" ? { state: "open", isDraft: true } : { state: state as string };
    harness.search = {
      data: { items: [item({ kind, ...reported, number: 9, author: "dev" })] },
      isFetching: false,
    };
    renderCard({ kind, number: 9 });

    expect(screen.getByTestId(`forge-link-card-state-${state}`).textContent).toContain(
      `workspace.git.pr.states.${state}`,
    );
    expect(screen.getByText("D")).toBeTruthy();
  });

  it.each([
    // A closed change request was turned down; a closed issue is most often simply done.
    ["change_request", TONE.danger],
    ["issue", TONE.muted],
  ] as const)("tints a closed %s pill in its tone", (kind, color) => {
    harness.search = {
      data: { items: [item({ kind, state: "closed", number: 9 })] },
      isFetching: false,
    };
    renderCard({ kind, number: 9 });

    const pill = screen.getByTestId("forge-link-card-state-closed");
    expect((pill.firstElementChild as HTMLElement).style.backgroundColor).toBe(color);
    expect(screen.getByText("workspace.git.pr.states.closed").style.color).toBe(color);
  });
});
