// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import type { ProjectHostEntry, ProjectSummary } from "@/utils/projects";
import ProjectSettingsScreen from "./project-settings-screen";

// Role queries otherwise compute styles for every ancestor of every element, which dominates
// these tests on a loaded machine. Nothing rendered here is hidden through CSS.
configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  projects: [] as unknown[],
  client: { current: null as unknown },
  snapshot: { current: null as unknown },
  customIcon: { current: true },
  icons: new Map<string, string | null>(),
  confirmDialog: vi.fn(),
  editSheet: { current: null as unknown },
}));

vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: h.projects }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => h.client.current,
  useHostRuntimeSnapshot: () => h.snapshot.current,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => h.customIcon.current }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => h.icons }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: h.confirmDialog }));
vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: ({ initial, iconDataUri }: { initial: string; iconDataUri: string | null }) => (
    <span data-testid="project-icon" data-uri={iconDataUri ?? ""}>
      {initial}
    </span>
  ),
}));
vi.mock("@/components/project-edit-sheet", () => ({
  ProjectEditSheet: (props: { visible: boolean; onClose: () => void }) => {
    h.editSheet.current = props;
    return props.visible ? (
      <div role="dialog" aria-label="edit project">
        <button type="button" onClick={props.onClose}>
          close edit
        </button>
      </div>
    ) : null;
  },
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/components/settings/headings/settings-info-tip", () => ({
  SettingsInfoTip: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div role="menu">{children}</div>
  ),
  DropdownMenuTrigger: ({
    children,
    accessibilityLabel,
  }: {
    children: React.ReactNode;
    accessibilityLabel: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    testID,
    onSelect,
  }: {
    children: React.ReactNode;
    testID: string;
    onSelect: () => void;
  }) => (
    <button type="button" role="menuitem" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    onClose,
    testID,
  }: {
    children: React.ReactNode;
    header: { title: string };
    onClose: () => void;
    testID: string;
  }) => (
    <div role="dialog" aria-label={header.title} data-testid={testID}>
      <button type="button" data-testid="sheet-dismiss" onClick={onClose}>
        dismiss
      </button>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    testID,
    accessibilityLabel,
    initialValue,
    onChangeText,
    onBlur,
  }: {
    testID: string;
    accessibilityLabel: string;
    initialValue: string;
    onChangeText: (text: string) => void;
    onBlur?: () => void;
  }) => (
    <textarea
      data-testid={testID}
      aria-label={accessibilityLabel}
      defaultValue={initialValue}
      onChange={(event) => onChangeText(event.target.value)}
      onBlur={onBlur}
    />
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    testID: string;
  }) => (
    <input
      type="checkbox"
      data-testid={testID}
      checked={value}
      onChange={(event) => onValueChange(event.target.checked)}
    />
  ),
}));

const REVISION = { mtimeMs: 10, size: 20 };

function hostEntry(overrides: Partial<ProjectHostEntry> = {}): ProjectHostEntry {
  return {
    serverId: "host-a",
    projectId: "project-a",
    projectName: "acme/app",
    projectCustomName: null,
    serverName: "alpha",
    isOnline: true,
    repoRoot: "/home/me/proj",
    workspaces: [],
    ...overrides,
  };
}

function project(host: ProjectHostEntry = hostEntry()): ProjectSummary {
  return { viewKey: "view-a", projectName: host.projectName, hosts: [host] };
}

function okRead(config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    config,
    revision: REVISION,
    requestId: "r",
    repoRoot: "/home/me/proj",
    ...extra,
  };
}

interface FakeClient {
  readProjectConfig: ReturnType<typeof vi.fn>;
  writeProjectConfig: ReturnType<typeof vi.fn>;
}

const toast: ToastApi = { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
let queryClient: QueryClient;
let client: FakeClient;
const onBack = vi.fn();

function renderScreen(props: Partial<React.ComponentProps<typeof ProjectSettingsScreen>> = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={toast}>
        <ProjectSettingsScreen
          serverId="host-a"
          projectId="project-a"
          onBackToProjects={onBack}
          showBackToProjects
          {...props}
        />
      </ToastApiProvider>
    </QueryClientProvider>,
  );
}

async function renderLoaded(config: Record<string, unknown> = {}, extra = {}) {
  client.readProjectConfig.mockResolvedValue(okRead(config, extra));
  const view = renderScreen();
  await view.findByTestId("save-button");
  return view;
}

function scriptRows(view: ReturnType<typeof render>): HTMLElement[] {
  return within(view.getByTestId("scripts-list")).queryAllByTestId(/^script-row-script-draft/);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient();
  client = {
    readProjectConfig: vi.fn(async () => okRead()),
    writeProjectConfig: vi.fn(async (input: { config: unknown }) => ({
      ok: true,
      config: input.config,
      revision: { mtimeMs: 11, size: 21 },
    })),
  };
  h.projects = [project()];
  h.client.current = client;
  h.snapshot.current = { connectionStatus: "online" };
  h.customIcon.current = true;
  h.icons = new Map();
  h.confirmDialog.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProjectSettingsScreen target", () => {
  it.each([
    ["the project is unknown on this host", () => (h.projects = [])],
    ["the host is offline", () => (h.projects = [project(hostEntry({ isOnline: false }))])],
    [
      "the project has no repository root",
      () => (h.projects = [project(hostEntry({ repoRoot: " " }))]),
    ],
    ["there is no client for the host", () => (h.client.current = null)],
  ])("explains that nothing is editable when %s", (_name, arrange) => {
    arrange();
    const view = renderScreen();
    expect(view.getByText("This project isn't editable on this host.")).toBeTruthy();
    expect(client.readProjectConfig).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("project-settings-back-button"));
    fireEvent.click(view.getByTestId("project-settings-back-link"));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it("omits the back controls when the layout already provides one", () => {
    h.projects = [];
    const view = renderScreen({ showBackToProjects: false });
    expect(view.getByText("This project isn't editable on this host.")).toBeTruthy();
    expect(view.queryByTestId("project-settings-back-button")).toBeNull();
    expect(view.queryByTestId("project-settings-back-link")).toBeNull();
  });

  it("replaces the form with the notice when the host drops after the config loaded", async () => {
    h.snapshot.current = { connectionStatus: "offline" };
    const view = renderScreen();
    expect(await view.findByText("This project isn't editable on this host.")).toBeTruthy();
    expect(view.queryByTestId("save-button")).toBeNull();
    // The project header stays so the user still sees which project this is.
    expect(view.getByRole("main")).toBeTruthy();
  });
});

describe("ProjectSettingsScreen super workspace project", () => {
  it("can be renamed but has no ait.json to read or save", () => {
    h.projects = [{ ...project(), projectKey: "ait-super-workspace" }];
    const view = renderScreen();

    expect(view.getByTestId("project-edit-button")).toBeTruthy();
    expect(view.queryByTestId("save-button")).toBeNull();
    expect(view.queryByTestId("loading-spinner")).toBeNull();
    expect(client.readProjectConfig).not.toHaveBeenCalled();
  });
});

describe("ProjectSettingsScreen loading", () => {
  it("shows a spinner while reading and then the project's saved configuration", async () => {
    let resolveRead: (value: unknown) => void = () => {};
    client.readProjectConfig.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
    );
    h.icons = new Map([["view-a", "data:image/png;base64,AA"]]);
    const view = renderScreen();
    expect(view.getByTestId("loading-spinner")).toBeTruthy();
    expect(client.readProjectConfig).toHaveBeenCalledWith("/home/me/proj");
    expect(within(view.getByRole("main")).getByText("acme/app")).toBeTruthy();
    expect(view.getByTestId("project-icon").textContent).toBe("AC");
    expect(view.getByTestId("project-icon").dataset.uri).toBe("data:image/png;base64,AA");

    await act(async () => {
      resolveRead(
        okRead({
          worktree: { setup: ["npm ci", "npm run build"], teardown: "docker compose down" },
          scripts: {
            dev: { command: "npm run dev\n--watch", type: "service", port: 3000 },
            lint: { command: "npm run lint" },
          },
          metadataGeneration: { commitMessage: { instructions: "Use conventional commits" } },
        }),
      );
    });
    expect(((await view.findByTestId("worktree-setup-input")) as HTMLTextAreaElement).value).toBe(
      "npm ci\nnpm run build",
    );
    expect((view.getByTestId("worktree-teardown-input") as HTMLTextAreaElement).value).toBe(
      "docker compose down",
    );
    expect(
      (view.getByTestId("metadata-prompt-commit-message-input") as HTMLTextAreaElement).value,
    ).toBe("Use conventional commits");
    const rows = scriptRows(view);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("dev")).toBeTruthy();
    expect(within(rows[0]).getByText("service · port 3000 · npm run dev")).toBeTruthy();
    expect(within(rows[1]).getByText("npm run lint")).toBeTruthy();
    expect(view.queryByText("Commit ait.json changes")).toBeNull();
  });

  it("warns when the worktree setup differs from the committed ait.json", async () => {
    const view = await renderLoaded({}, { hasUncommittedWorktreeSetupChanges: true });
    expect(view.getByText("Commit ait.json changes")).toBeTruthy();
    expect(view.getByText("No scripts yet.")).toBeTruthy();
  });

  it.each([
    ["invalid_project_config", "invalid-callout", "ait.json couldn't be parsed"],
    ["project_not_found", "project-not-found-callout", "This host doesn't have this project"],
    ["read_failed", "read-failed-callout", "Couldn't load ait.json"],
  ])("explains a %s read failure and reloads on request", async (code, testId, title) => {
    client.readProjectConfig.mockResolvedValue({ ok: false, error: { code } });
    const view = renderScreen();
    const callout = await view.findByTestId(testId);
    expect(within(callout).getByText(title)).toBeTruthy();
    const calls = client.readProjectConfig.mock.calls.length;
    client.readProjectConfig.mockResolvedValue(okRead());
    fireEvent.click(view.getByTestId(`${testId}-action-0`));
    expect(await view.findByTestId("save-button")).toBeTruthy();
    expect(client.readProjectConfig.mock.calls.length).toBeGreaterThan(calls);
  });

  it("shows the transport error's own message, or a fallback when it has none", async () => {
    client.readProjectConfig.mockRejectedValue(new Error("socket closed"));
    const view = renderScreen();
    const callout = await view.findByTestId("read-transport-callout");
    expect(within(callout).getByText("socket closed")).toBeTruthy();
    cleanup();

    queryClient = new QueryClient();
    client.readProjectConfig.mockRejectedValue("timed out");
    const text = renderScreen();
    expect(
      within(await text.findByTestId("read-transport-callout")).getByText("timed out"),
    ).toBeTruthy();
    cleanup();

    queryClient = new QueryClient();
    client.readProjectConfig.mockRejectedValue({ reason: "opaque" });
    const fallback = renderScreen();
    expect(
      within(await fallback.findByTestId("read-transport-callout")).getByText(
        "The host didn't respond.",
      ),
    ).toBeTruthy();
  });
});

describe("ProjectSettingsScreen project header", () => {
  it("opens a fresh edit sheet seeded from the project each time", async () => {
    h.projects = [project(hostEntry({ projectCustomName: "Acme", customIconRevision: "rev-1" }))];
    const view = await renderLoaded();
    expect(view.queryByRole("dialog", { name: "edit project" })).toBeNull();
    fireEvent.click(view.getByTestId("project-edit-button"));
    expect(view.getByRole("dialog", { name: "edit project" })).toBeTruthy();
    expect(h.editSheet.current).toMatchObject({
      serverId: "host-a",
      projectId: "project-a",
      projectViewKey: "view-a",
      supportsCustomIcon: true,
      snapshot: {
        projectName: "acme/app",
        projectCustomName: "Acme",
        hasCustomIcon: true,
        currentIconDataUri: null,
      },
    });
    fireEvent.click(view.getByRole("button", { name: "close edit" }));
    expect(view.queryByRole("dialog", { name: "edit project" })).toBeNull();
  });

  it("goes back to the project list from the loaded page", async () => {
    const view = await renderLoaded();
    fireEvent.click(view.getByTestId("project-settings-back-link"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe("ProjectSettingsScreen saving", () => {
  it("writes the edited configuration against the loaded revision and confirms it", async () => {
    const view = await renderLoaded({ worktree: { setup: "npm ci" }, other: { keep: true } });
    fireEvent.change(view.getByTestId("worktree-setup-input"), { target: { value: "pnpm i" } });
    fireEvent.change(view.getByTestId("worktree-teardown-input"), {
      target: { value: "make clean" },
    });
    fireEvent.change(view.getByTestId("metadata-prompt-branch-name-input"), {
      target: { value: "Use kebab case" },
    });
    await act(async () => {
      fireEvent.click(view.getByTestId("save-button"));
    });
    expect(client.writeProjectConfig).toHaveBeenCalledTimes(1);
    const written = client.writeProjectConfig.mock.calls[0][0];
    expect(written.repoRoot).toBe("/home/me/proj");
    expect(written.expectedRevision).toEqual(REVISION);
    expect(written.config).toMatchObject({
      other: { keep: true },
      worktree: { setup: "pnpm i", teardown: "make clean" },
      metadataGeneration: { branchName: { instructions: "Use kebab case" } },
    });
    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith(expect.any(String), { variant: "success" }),
    );
    // The saved result replaces the cached read, so the next save uses the new revision.
    expect(
      queryClient.getQueryData<{ revision: unknown }>(["project-config", "host-a", "/home/me/proj"])
        ?.revision,
    ).toEqual({ mtimeMs: 11, size: 21 });
    expect(view.queryByTestId("write-failed-callout")).toBeNull();
  });

  it("blocks saving over a newer file until the user reloads it", async () => {
    client.writeProjectConfig.mockResolvedValue({
      ok: false,
      error: { code: "stale_project_config" },
    });
    const view = await renderLoaded();
    await act(async () => {
      fireEvent.click(view.getByTestId("save-button"));
    });
    const callout = await view.findByTestId("stale-callout");
    expect(within(callout).getByText("Config changed on disk")).toBeTruthy();
    expect(view.getByTestId("save-button").getAttribute("aria-disabled")).toBe("true");

    client.readProjectConfig.mockResolvedValue(
      okRead({ worktree: { setup: "from disk" } }, { revision: { mtimeMs: 99, size: 1 } }),
    );
    await act(async () => {
      fireEvent.click(view.getByTestId("stale-callout-action-0"));
    });
    await waitFor(() =>
      expect((view.getByTestId("worktree-setup-input") as HTMLTextAreaElement).value).toBe(
        "from disk",
      ),
    );
    expect(view.queryByTestId("stale-callout")).toBeNull();
    expect(view.getByTestId("save-button").getAttribute("aria-disabled")).not.toBe("true");
  });

  it("offers a retry and a reload when the write is rejected by the daemon", async () => {
    client.writeProjectConfig.mockResolvedValueOnce({
      ok: false,
      error: { code: "write_failed" },
    });
    const view = await renderLoaded();
    await act(async () => {
      fireEvent.click(view.getByTestId("save-button"));
    });
    expect(
      within(await view.findByTestId("write-failed-callout")).getByText("Couldn't save ait.json"),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.getByTestId("write-failed-callout-action-0"));
    });
    await waitFor(() => expect(view.queryByTestId("write-failed-callout")).toBeNull());
    expect(client.writeProjectConfig).toHaveBeenCalledTimes(2);
  });

  it("treats a transport failure as a failed write and clears it on reload", async () => {
    client.writeProjectConfig.mockRejectedValue(new Error("socket closed"));
    const view = await renderLoaded();
    await act(async () => {
      fireEvent.click(view.getByTestId("save-button"));
    });
    expect(await view.findByTestId("write-failed-callout")).toBeTruthy();
    expect(toast.show).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(view.getByTestId("write-failed-callout-action-1"));
    });
    expect(view.queryByTestId("write-failed-callout")).toBeNull();
  });
});

describe("ProjectSettingsScreen scripts", () => {
  it("adds a script through the sheet and saves it with the configuration", async () => {
    const view = await renderLoaded();
    fireEvent.click(view.getByTestId("scripts-add-button"));
    const sheet = view.getByRole("dialog", { name: "New script" });
    // An unnamed script would be lost on write, so the page cannot be saved meanwhile.
    expect(view.getByTestId("save-button").getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(within(sheet).getByTestId("script-edit-save"));
    expect(within(sheet).getByTestId("script-edit-name-error").textContent).toBe(
      "Name is required",
    );
    expect(within(sheet).getByTestId("script-edit-command-error").textContent).toBe(
      "Command is required",
    );

    fireEvent.change(within(sheet).getByTestId("script-edit-name"), { target: { value: "dev" } });
    fireEvent.change(view.getByTestId("script-edit-command"), {
      target: { value: "npm run dev" },
    });
    fireEvent.click(view.getByTestId("script-edit-service-toggle"));
    expect(view.getByRole("dialog", { name: "Edit dev" })).toBeTruthy();
    fireEvent.click(view.getByTestId("script-edit-save"));
    expect(view.queryByTestId("script-edit-modal")).toBeNull();

    const row = within(view.getByTestId("scripts-list")).getByTestId(/^script-row-script-draft/);
    expect(within(row).getByText("service · npm run dev")).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.getByTestId("save-button"));
    });
    expect(client.writeProjectConfig.mock.calls[0][0].config.scripts).toEqual({
      dev: { command: "npm run dev", type: "service" },
    });
  });

  it("drops a script that was added and then dismissed without saving", async () => {
    const view = await renderLoaded();
    fireEvent.click(view.getByTestId("scripts-add-button"));
    fireEvent.change(view.getByTestId("script-edit-name"), { target: { value: "dev" } });
    fireEvent.click(view.getByTestId("script-edit-cancel"));
    expect(view.queryByTestId("script-edit-modal")).toBeNull();
    expect(view.getByText("No scripts yet.")).toBeTruthy();
  });

  it("restores an existing script when its edit sheet is dismissed", async () => {
    const view = await renderLoaded({ scripts: { dev: { command: "npm run dev" } } });
    const row = scriptRows(view)[0];
    fireEvent.click(within(row).getByText("dev"));
    fireEvent.change(view.getByTestId("script-edit-name"), { target: { value: "renamed" } });
    expect(within(scriptRows(view)[0]).getByText("renamed")).toBeTruthy();
    fireEvent.click(view.getByTestId("sheet-dismiss"));
    expect(within(scriptRows(view)[0]).getByText("dev")).toBeTruthy();
  });

  it("shows field errors only after a field was left, and rejects duplicate names", async () => {
    const view = await renderLoaded({
      scripts: { dev: { command: "npm run dev" }, lint: { command: "npm run lint" } },
    });
    fireEvent.click(within(scriptRows(view)[1]).getByRole("menuitem", { name: "Edit" }));
    const name = view.getByTestId("script-edit-name");
    fireEvent.change(name, { target: { value: "dev" } });
    expect(view.queryByTestId("script-edit-name-error")).toBeNull();
    fireEvent.blur(name);
    expect(view.getByTestId("script-edit-name-error").textContent).toBe(
      "Another script already uses this name",
    );
    const command = view.getByTestId("script-edit-command");
    fireEvent.change(command, { target: { value: "  " } });
    fireEvent.blur(command);
    expect(view.getByTestId("script-edit-command-error").textContent).toBe("Command is required");
    fireEvent.click(view.getByTestId("script-edit-save"));
    // Still invalid: the sheet stays open.
    expect(view.getByTestId("script-edit-modal")).toBeTruthy();
  });

  it("removes a script only after the user confirms", async () => {
    const view = await renderLoaded({
      scripts: { dev: { command: "npm run dev" }, "": { command: "true" } },
    });
    expect(within(scriptRows(view)[1]).getByText("Untitled script")).toBeTruthy();

    h.confirmDialog.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(within(scriptRows(view)[0]).getByRole("menuitem", { name: "Remove" }));
    });
    expect(h.confirmDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Remove dev?", destructive: true }),
    );
    expect(scriptRows(view)).toHaveLength(2);

    await act(async () => {
      fireEvent.click(within(scriptRows(view)[1]).getByRole("menuitem", { name: "Remove" }));
    });
    expect(h.confirmDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Remove this script?" }),
    );
    expect(scriptRows(view)).toHaveLength(1);
    expect(within(scriptRows(view)[0]).getByText("dev")).toBeTruthy();
  });
});
