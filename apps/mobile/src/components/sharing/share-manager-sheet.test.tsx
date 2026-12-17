// @vitest-environment jsdom
import "fake-indexeddb/auto";
import type { ComponentProps, ReactNode } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { ShareGroup, ShareSetting } from "@ait/protocol/messages";
import type { ComboboxProps } from "@/components/ui/combobox";
import type { Switch } from "@/components/ui/switch";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import type { HostProfile } from "@/types/host-connection";
import { ShareManagerSheet, type ShareResourceTarget } from "./share-manager-sheet";

type ShareClient = Pick<DaemonClient, "listShares" | "setShare" | "removeShare">;
const state = vi.hoisted(() => ({
  hosts: [] as HostProfile[],
  clients: new Map<string, ShareClient>(),
  activeServerId: "remote" as string | null,
  localServerId: "local" as string | null,
  openExternalUrl: vi.fn(async (_url: string) => {}),
  createShareInvitation:
    vi.fn<(center: string, shareId: string, recipient: string) => Promise<string>>(),
  copy: vi.fn(async (_url: string) => true),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHosts: () => state.hosts,
  useHostRuntimeClient: (serverId: string) => state.clients.get(serverId) ?? null,
}));
vi.mock("@/runtime/account-state", () => ({
  useAccountState: (
    select: (account: { center: string; status: string; accountId: string }) => unknown,
  ) => select({ center: "https://center.test/api", status: "online", accountId: "owner" }),
  createShareInvitation: state.createShareInvitation,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: state.copy }));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: ReactNode }) => (
    <div>
      {label}
      {children}
    </div>
  ),
  FormTextInput: ({
    accessibilityLabel,
    onChangeText,
  }: {
    accessibilityLabel: string;
    onChangeText: (value: string) => void;
  }) => (
    <input aria-label={accessibilityLabel} onChange={(event) => onChangeText(event.target.value)} />
  ),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: state.openExternalUrl }));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerId: () => state.localServerId,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () =>
    state.activeServerId ? { serverId: state.activeServerId, workspaceId: "workspace" } : null,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    footer,
  }: {
    visible: boolean;
    children: ReactNode;
    footer?: ReactNode;
  }) =>
    visible ? (
      <>
        {children}
        {footer}
      </>
    ) : null,
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
  }: ComponentProps<typeof Switch>) => (
    <button
      role="switch"
      aria-label={accessibilityLabel}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange?.(!value)}
    />
  ),
}));
// Exercise the production HostPicker with a lightweight overlay surface.
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({ options, value, onSelect, open }: ComboboxProps) =>
    open ? (
      <div>
        {options.map((option) => (
          <button
            key={option.id}
            aria-pressed={value === option.id}
            onClick={() => onSelect(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    ) : null,
  ComboboxItem: () => null,
}));

const group: ShareGroup = {
  groupId: "11111111-1111-4111-8111-111111111111",
  name: "Team",
  myRole: "admin",
  status: "active",
};
const target: ShareResourceTarget = {
  serverId: "local",
  resourceKind: "project",
  resourceKey: "local-project",
  displayName: "Project",
  projectHosts: [
    { serverId: "local", projectId: "local-project" },
    { serverId: "remote", projectId: "remote-project" },
    { serverId: "guest", projectId: "guest-project" },
  ],
};

function share(
  resourceKey: string,
  resourceKind: ShareSetting["resourceKind"] = "project",
): ShareSetting {
  return {
    resourceKind,
    resourceKey,
    groupId: group.groupId,
    permission: "operate",
    audience: "group",
    recipients: [],
    settingId: "22222222-2222-4222-8222-222222222222",
    state: "accepted",
    missingRecipients: [],
  };
}

function client(shares: ShareSetting[] = []) {
  return {
    listShares: vi
      .fn<ShareClient["listShares"]>()
      .mockResolvedValue({ requestId: "list", groups: [group], shares }),
    setShare: vi.fn<ShareClient["setShare"]>().mockImplementation(async (input) => ({
      requestId: "set",
      share: share(input.resourceKey, input.resourceKind),
    })),
    removeShare: vi
      .fn<ShareClient["removeShare"]>()
      .mockImplementation(async (input) => ({ requestId: "remove", ...input, removed: true })),
  };
}

function host(serverId: string): HostProfile {
  return {
    serverId,
    label: `Host ${serverId}`,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [{ id: "direct", type: "directTcp", endpoint: "localhost:1234" }],
    preferredConnectionId: "direct",
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
  };
}

function sheet(resource = target, visible = true) {
  return <ShareManagerSheet visible={visible} target={resource} onClose={() => {}} />;
}

function chooseHost(view: ReturnType<typeof render>, serverId: string) {
  fireEvent.click(view.getByTestId("share-host-picker"));
  fireEvent.click(view.getByRole("button", { name: `Host ${serverId}` }));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  const guest = host("guest");
  guest.connections = [
    {
      id: "guest-relay",
      type: "accountRelay",
      hostId: "33333333-3333-4333-8333-333333333333",
      center: "https://center.test/api",
      nodeId: "node",
      shareId: "44444444-4444-4444-8444-444444444444",
      shareResourceKind: "project",
    },
  ];
  state.hosts = [host("local"), host("remote"), host("other"), guest];
  state.clients = new Map([
    ["local", client()],
    ["remote", client()],
    ["guest", client()],
  ]);
  state.openExternalUrl.mockClear();
  state.createShareInvitation.mockReset();
  state.copy.mockClear();
  state.activeServerId = "remote";
  state.localServerId = "local";
});
afterEach(cleanup);

describe("project sharing host selection", () => {
  it("defaults to the current Host and only offers owned Hosts containing the project", async () => {
    const view = render(sheet());
    await view.findByRole("switch", { name: "Team" });
    expect(view.getByTestId("share-host-picker").textContent).toBe("Host remote");
    expect(state.clients.get("remote")?.listShares).toHaveBeenCalledOnce();
    expect(state.clients.get("local")?.listShares).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("share-host-picker"));
    expect(view.getByRole("button", { name: "Host remote" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(view.getByRole("button", { name: "Host local" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Host guest" })).toBeNull();
    expect(view.queryByRole("button", { name: "Host other" })).toBeNull();
  });

  it.each([null, "other", "guest"])(
    "defaults to the local Host when %s has no eligible placement",
    async (activeServerId) => {
      state.activeServerId = activeServerId;
      const view = render(sheet());
      await view.findByRole("switch", { name: "Team" });
      expect(view.getByTestId("share-host-picker").textContent).toBe("Host local");
    },
  );

  it("falls back to the project's Host when neither current nor local Host contains it", async () => {
    state.activeServerId = "other";
    state.localServerId = "other";
    const view = render(sheet());
    await view.findByRole("switch", { name: "Team" });
    expect(view.getByTestId("share-host-picker").textContent).toBe("Host local");
  });

  it("loads and changes each Host's own project sharing independently", async () => {
    const remote = client([share("local-project"), share("remote-project", "workspace")]);
    const local = client([share("local-project")]);
    state.clients.set("remote", remote);
    state.clients.set("local", local);
    const view = render(sheet());
    let toggle = await view.findByRole("switch", { name: "Team" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => fireEvent.click(toggle));
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(remote.setShare).toHaveBeenCalledWith({
      resourceKind: "project",
      resourceKey: "remote-project",
      groupId: group.groupId,
      displayName: "Project",
      projectName: undefined,
    });
    expect(local.setShare).not.toHaveBeenCalled();

    chooseHost(view, "local");
    toggle = await view.findByRole("switch", { name: "Team" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(toggle));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(local.removeShare).toHaveBeenCalledWith({
      resourceKind: "project",
      resourceKey: "local-project",
      groupId: group.groupId,
    });
    expect(remote.removeShare).not.toHaveBeenCalled();
  });

  it.each([false, true])("ignores an old Host's late response (failure: %s)", async (fails) => {
    const pending = Promise.withResolvers<Awaited<ReturnType<ShareClient["listShares"]>>>();
    const remote = client();
    remote.listShares.mockReturnValue(pending.promise);
    state.clients.set("remote", remote);
    const view = render(sheet());
    chooseHost(view, "local");
    const toggle = await view.findByRole("switch", { name: "Team" });
    await act(async () => {
      if (fails) pending.reject(new Error("old request failed"));
      else
        pending.resolve({
          requestId: "list-old",
          groups: [{ ...group, name: "Old Host Team" }],
          shares: [share("remote-project")],
        });
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(view.queryByText("Old Host Team")).toBeNull();
    expect(view.queryByText(i18n.t("sharing.loadError"))).toBeNull();
  });

  it("creates and copies an invitation for a published direct share without any groups", async () => {
    const remote = client();
    const grouped = share("remote-project");
    const direct = { ...grouped, groupId: null, audience: "people", state: "pending" } as const;
    const published = {
      ...direct,
      state: "accepted" as const,
      shareId: "55555555-5555-4555-8555-555555555555",
    };
    remote.listShares
      .mockResolvedValueOnce({ requestId: "initial", groups: [], shares: [] })
      .mockResolvedValue({ requestId: "published", groups: [], shares: [published] });
    remote.setShare.mockResolvedValue({ requestId: "new", share: direct });
    state.clients.set("remote", remote);
    const view = render(sheet());
    const toggle = await view.findByRole("switch", { name: i18n.t("sharing.direct") });

    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(toggle));
      expect(remote.setShare).toHaveBeenCalledWith({
        resourceKind: "project",
        resourceKey: "remote-project",
        audience: "people",
        displayName: "Project",
        projectName: undefined,
      });
      const inviteLabel = i18n.t("sharing.openInvitations");
      expect(view.queryByRole("button", { name: inviteLabel })).toBeNull();
      const generateLabel = i18n.t("sharing.invitation.generate");
      expect(view.queryByRole("button", { name: generateLabel })).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1500)); // virtual time

      const link = "https://center.test/dash/share-invite#issued";
      state.createShareInvitation.mockResolvedValue(link);
      fireEvent.change(
        view.getByRole("textbox", { name: i18n.t("sharing.invitation.recipient") }),
        {
          target: { value: " @alice " },
        },
      );
      await act(async () => fireEvent.click(view.getByRole("button", { name: generateLabel })));
      expect(state.createShareInvitation).toHaveBeenCalledExactlyOnceWith(
        "https://center.test/api",
        published.shareId,
        "@alice",
      );
      expect(view.getByText(link)).toBeTruthy();
      expect(state.openExternalUrl).not.toHaveBeenCalled();
      await act(async () =>
        fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.invitation.copyLink") })),
      );
      expect(state.copy).toHaveBeenCalledExactlyOnceWith(link);
      expect(view.getByRole("button", { name: i18n.t("common.states.copied") })).toBeTruthy();

      fireEvent.click(view.getByRole("button", { name: inviteLabel }));
      expect(state.openExternalUrl).toHaveBeenCalledWith(
        `https://center.test/dash/shares/${published.shareId}`,
      );
      await act(async () => fireEvent.click(toggle));
      expect(remote.removeShare).toHaveBeenCalledWith({
        resourceKind: "project",
        resourceKey: "remote-project",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the selected Host fixed while a sharing update is pending", async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<ShareClient["setShare"]>>>();
    const remote = client();
    remote.setShare.mockReturnValue(pending.promise);
    state.clients.set("remote", remote);
    const view = render(sheet());
    fireEvent.click(await view.findByRole("switch", { name: "Team" }));
    expect(view.getByTestId("share-host-picker").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(view.getByTestId("share-host-picker"));
    expect(view.queryByRole("button", { name: "Host local" })).toBeNull();
    await act(async () => pending.resolve({ requestId: "set", share: share("remote-project") }));
    chooseHost(view, "local");
    await view.findByRole("switch", { name: "Team" });
    expect(view.getByTestId("share-host-picker").textContent).toBe("Host local");
  });

  it("resets to the current Host when reopened", async () => {
    const view = render(sheet());
    await view.findByRole("switch", { name: "Team" });
    chooseHost(view, "local");
    await view.findByRole("switch", { name: "Team" });
    view.rerender(sheet(target, false));
    view.rerender(sheet());
    await view.findByRole("switch", { name: "Team" });
    expect(view.getByTestId("share-host-picker").textContent).toBe("Host remote");
  });

  it("shows an unavailable Host error and lets the user choose another Host", async () => {
    state.clients.delete("remote");
    const view = render(sheet());
    expect(view.getByText(i18n.t("sharing.hostUnavailable"))).toBeTruthy();
    expect(view.queryByRole("switch")).toBeNull();
    chooseHost(view, "local");
    await view.findByRole("switch", { name: "Team" });
    expect(view.queryByText(i18n.t("sharing.hostUnavailable"))).toBeNull();
  });

  it.each(["workspace", "node"] as const)(
    "keeps %s sharing on its original Host",
    async (resourceKind) => {
      const view = render(sheet({ ...target, resourceKind }));
      await view.findByRole("switch", { name: "Team" });
      expect(view.queryByTestId("share-host-picker")).toBeNull();
      expect(state.clients.get("local")?.listShares).toHaveBeenCalledOnce();
      expect(state.clients.get("remote")?.listShares).not.toHaveBeenCalled();
    },
  );

  it("does not allow a received project share to be shared again", () => {
    const view = render(
      sheet({
        ...target,
        serverId: "guest",
        resourceKey: "guest-project",
        projectHosts: [{ serverId: "guest", projectId: "guest-project" }],
      }),
    );
    expect(view.getByText(i18n.t("sharing.ownerOnly"))).toBeTruthy();
    expect(view.queryByTestId("share-host-picker")).toBeNull();
    expect(state.clients.get("guest")?.listShares).not.toHaveBeenCalled();
  });
});

describe("project sharing failures", () => {
  it.each([
    ["forbidden", "sharing.ownerOnly"],
    ["not_implemented", "sharing.unsupported"],
    [null, "sharing.loadError"],
  ] as const)("explains a list the Host refused with code %s", async (code, message) => {
    const remote = client();
    remote.listShares.mockRejectedValue(
      code ? Object.assign(new Error("refused"), { code }) : "offline",
    );
    state.clients.set("remote", remote);

    const view = render(sheet());

    expect(await view.findByText(i18n.t(message))).toBeTruthy();
    expect(view.queryByRole("switch")).toBeNull();
  });

  it("shows a sharing change the Host rejected and keeps the switch as it was", async () => {
    const remote = client();
    remote.setShare.mockRejectedValue(new Error("Group is archived"));
    state.clients.set("remote", remote);
    const view = render(sheet());
    const team = await view.findByRole("switch", { name: "Team" });

    await act(async () => fireEvent.click(team));

    expect(view.getByText("Group is archived")).toBeTruthy();
    expect(team.getAttribute("aria-checked")).toBe("false");
  });

  it("drops a pending direct share the Host withdrew, after a failed check", async () => {
    const remote = client();
    const direct = {
      ...share("remote-project"),
      groupId: null,
      audience: "people",
      state: "pending",
    } as const;
    remote.listShares
      .mockResolvedValueOnce({ requestId: "initial", groups: [], shares: [direct] })
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValue({ requestId: "gone", groups: [], shares: [] });
    state.clients.set("remote", remote);

    vi.useFakeTimers();
    try {
      const view = render(sheet());
      await act(async () => vi.advanceTimersByTimeAsync(0)); // virtual time
      expect(view.getByText(i18n.t("sharing.status.waiting"))).toBeTruthy();

      await act(async () => vi.advanceTimersByTimeAsync(1500)); // virtual time
      expect(view.getByText(i18n.t("sharing.status.waiting"))).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(1500)); // virtual time

      expect(view.getByText(i18n.t("sharing.directHint"))).toBeTruthy();
      expect(remote.listShares).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when the invitations page cannot be opened", async () => {
    const remote = client();
    const published = {
      ...share("remote-project"),
      groupId: null,
      audience: "people",
      state: "accepted",
      shareId: "55555555-5555-4555-8555-555555555555",
    } as const;
    remote.listShares.mockResolvedValue({ requestId: "list", groups: [], shares: [published] });
    state.clients.set("remote", remote);
    state.openExternalUrl.mockRejectedValueOnce(new Error("blocked"));
    const view = render(sheet());

    fireEvent.click(await view.findByRole("button", { name: i18n.t("sharing.openInvitations") }));

    expect(await view.findByText(i18n.t("sharing.openInvitationsError"))).toBeTruthy();
  });
});

it("keeps the original member selection when switching from a legacy role to Viewer", async () => {
  const old = {
    ...share("remote-project"),
    audience: "members" as const,
    recipients: ["55555555-5555-4555-8555-555555555555"],
  };
  const remote = client([old]);
  state.clients.set("remote", remote);
  const view = render(sheet());
  fireEvent.click(await view.findByTestId(`share-role-${old.settingId}`));
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.permission.viewer") }));
  await waitFor(() =>
    expect(remote.setShare).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: "members",
        groupId: group.groupId,
        resourceKey: "remote-project",
        recipients: old.recipients,
        permission: "viewer",
      }),
    ),
  );
  expect(remote.removeShare).not.toHaveBeenCalled();
});

it("offers Viewer and Collaborator on an individual session, without the task inbox", async () => {
  const session = { ...share("agent-id", "agent"), permission: "viewer" as const };
  const local = client([session]);
  state.clients.set("local", local);
  const view = render(
    sheet({
      serverId: "local",
      resourceKind: "agent",
      resourceKey: session.resourceKey,
      displayName: "Home",
    }),
  );
  fireEvent.click(await view.findByTestId(`share-role-${session.settingId}`));
  expect(view.queryByRole("button", { name: i18n.t("sharing.permission.submitter") })).toBeNull();
  expect(view.queryByRole("button", { name: i18n.t("sharing.permission.custom") })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.permission.collaborator") }));
  await waitFor(() =>
    expect(local.setShare).toHaveBeenCalledWith(
      expect.objectContaining({ resourceKey: "agent-id", permission: "collaborator" }),
    ),
  );
  expect(await view.findByText(i18n.t("sharing.agentWrite"))).toBeTruthy();
});

it("publishes a submit-only group directly without a temporary viewer grant", async () => {
  const remote = client();
  state.clients.set("remote", remote);
  const view = render(sheet());
  fireEvent.click(await view.findByTestId("share-role-" + group.groupId));
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.permission.submitter") }));
  expect(remote.setShare).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(view.getByRole("switch", { name: "Team" })));
  expect(remote.setShare).toHaveBeenCalledTimes(1);
  expect(remote.setShare).toHaveBeenCalledWith(
    expect.objectContaining({
      groupId: group.groupId,
      permission: "submitter",
    }),
  );
});

it("edits a collaborator draft, cancels without saving, and reopens custom access", async () => {
  const existing = { ...share("remote-project"), permission: "collaborator" as const };
  const remote = client([existing]);
  remote.setShare.mockImplementation(async (input) => ({
    requestId: "set",
    share: { ...existing, permission: input.permission! },
  }));
  state.clients.set("remote", remote);
  const view = render(sheet());
  const open = async () => {
    fireEvent.click(await view.findByTestId("share-role-" + existing.settingId));
    fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.permission.custom") }));
  };
  const choice = (key: string, allowed: boolean) =>
    view.getByRole("button", {
      name:
        i18n.t("sharing.custom." + key) +
        " (" +
        i18n.t(allowed ? "sharing.allow" : "sharing.custom.deny") +
        ")",
    });
  const change = (key: string, allow: boolean) => {
    fireEvent.click(choice(key, !allow));
    fireEvent.click(
      view.getByRole("button", {
        name: i18n.t(allow ? "sharing.allow" : "sharing.custom.deny"),
      }),
    );
  };
  await open();
  expect(choice("create", true)).toBeTruthy();
  change("approve", true);
  fireEvent.click(view.getByRole("button", { name: i18n.t("common.actions.cancel") }));
  expect(remote.setShare).not.toHaveBeenCalled();
  await open();
  change("approve", true);
  change("control", false);
  expect(choice("approve", false).getAttribute("aria-disabled")).toBe("true");
  expect(view.getByText(i18n.t("sharing.custom.needsControl"))).toBeTruthy();
  await act(async () =>
    fireEvent.click(view.getByRole("button", { name: i18n.t("common.actions.save") })),
  );
  expect(remote.setShare).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      permission: {
        custom: {
          files: "edit",
          download: true,
          agents: "all",
          control: "disabled",
          create: true,
          approve: false,
          terminal: "edit",
          git: "local",
        },
      },
    }),
  );
  await open();
  expect(choice("control", false)).toBeTruthy();
});

it("sets a direct share's custom grant before opening access", async () => {
  const remote = client();
  state.clients.set("remote", remote);
  const view = render(sheet());
  fireEvent.click(await view.findByTestId("share-role-people"));
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.permission.custom") }));
  fireEvent.click(
    view.getByRole("button", {
      name: i18n.t("sharing.custom.download") + " (" + i18n.t("sharing.allow") + ")",
    }),
  );
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.custom.deny") }));
  fireEvent.click(view.getByRole("button", { name: i18n.t("common.actions.save") }));
  expect(remote.setShare).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(view.getByRole("switch", { name: i18n.t("sharing.direct") })),
  );
  expect(remote.setShare).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      audience: "people",
      permission: {
        custom: expect.objectContaining({ files: "view", download: false, control: "disabled" }),
      },
    }),
  );
});
