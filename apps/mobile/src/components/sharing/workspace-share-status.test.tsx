// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createContext, useContext, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ShareSetting } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { WorkspaceShareStatus } from "./workspace-share-status";

const h = vi.hoisted(() => ({
  shares: [] as { setting: unknown; groupName: null; visits: never[] }[],
  asked: [] as unknown[][],
}));

vi.mock("@/sharing/share-lists", () => ({
  refreshOutgoingShares: vi.fn(),
  useWorkspaceShares: (...input: unknown[]) => {
    h.asked.push(input);
    return h.shares;
  },
}));

vi.mock("./share-manager-sheet", () => ({
  ShareManagerSheet: ({ target }: { target: { resourceKind: string; resourceKey: string } }) => (
    <div data-testid="sharing-target">{`${target.resourceKind}:${target.resourceKey}`}</div>
  ),
}));

vi.mock("@/components/ui/dropdown-menu", () => {
  const Open = createContext<(open: boolean) => void>(() => {});
  return {
    DropdownMenu: (props: { children: ReactNode; onOpenChange: (open: boolean) => void }) => (
      <Open.Provider value={props.onOpenChange}>{props.children}</Open.Provider>
    ),
    DropdownMenuTrigger: (props: { children: ReactNode; accessibilityLabel: string }) => {
      const open = useContext(Open);
      return (
        <button type="button" aria-label={props.accessibilityLabel} onClick={() => open(true)}>
          {props.children}
        </button>
      );
    },
    DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  };
});

const SERVER_ID = "host";
const workspaceGrant: ShareSetting = {
  settingId: "parent",
  resourceKind: "workspace",
  resourceKey: "w1",
  displayName: "Atlas",
  audience: "people",
  state: "accepted",
  shareId: "one",
  permission: "viewer",
  recipients: [],
  missingRecipients: [],
};

function share(setting: ShareSetting) {
  return { setting, groupName: null, visits: [] as never[] };
}

function t(key: string): string {
  return i18n.t(key);
}

function show(agentId: string | null) {
  return render(<WorkspaceShareStatus serverId={SERVER_ID} workspaceId="w1" agentId={agentId} />);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.shares = [];
  h.asked = [];
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.setWorkspaces(
    SERVER_ID,
    new Map([["w1", { id: "w1", projectId: "p1" } as unknown as WorkspaceDescriptor]]),
  );
  store.setAgents(
    SERVER_ID,
    new Map([["a1", { id: "a1", title: "Fix login", archivedAt: null } as unknown as Agent]]),
  );
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
});

it("takes no room while nothing is shared", () => {
  const view = show("a1");
  expect(view.container.textContent).toBe("");
  expect(h.asked.at(-1)).toEqual([SERVER_ID, { id: "w1", projectId: "p1" }, "a1"]);
});

it("marks a shared workspace with no session in view and manages the grant behind it", () => {
  h.shares = [share(workspaceGrant)];
  show(null);
  expect(h.asked.at(-1)).toEqual([SERVER_ID, { id: "w1", projectId: "p1" }, undefined]);
  const pill = screen.getByLabelText(t("sharing.sharedNow"));
  expect(pill.textContent).toBe(t("sharing.sharedNow"));

  fireEvent.click(pill);
  // No session in view: only the covering grant can be managed.
  expect(screen.getAllByRole("button")).toHaveLength(2);
  fireEvent.click(
    screen.getByLabelText(`${t("sharing.manage")} · ${t("sharing.scope.workspace")} · Atlas`),
  );
  expect(screen.getByTestId("sharing-target").textContent).toBe("workspace:w1");
});

it("offers sharing just the session in view, and stops counting it once archived", () => {
  h.shares = [share(workspaceGrant)];
  show("a1");
  fireEvent.click(screen.getByLabelText(t("sharing.sharedNow")));
  fireEvent.click(screen.getByText(`${t("sharing.sessionSharing")}…`));
  expect(screen.getByTestId("sharing-target").textContent).toBe("agent:a1");

  act(() =>
    useSessionStore
      .getState()
      .setAgents(
        SERVER_ID,
        new Map([
          ["a1", { id: "a1", title: "Fix login", archivedAt: new Date() } as unknown as Agent],
        ]),
      ),
  );
  expect(h.asked.at(-1)).toEqual([SERVER_ID, { id: "w1", projectId: "p1" }, undefined]);
});
