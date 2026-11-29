/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { AddProjectFlow } from "@/components/add-project-flow";
import { AddProjectFlowHost } from "@/components/add-project-flow-host";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

type Feature =
  | "projectAdd"
  | "stableProjectIdentity"
  | "projectGithubClone"
  | "workspaceGithubRepositorySearch"
  | "projectCreateDirectory";

const ALL_FEATURES: Feature[] = [
  "projectAdd",
  "stableProjectIdentity",
  "projectGithubClone",
  "workspaceGithubRepositorySearch",
  "projectCreateDirectory",
];

const mocks = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  statuses: new Map<string, string>(),
  features: new Map<string, Map<string, boolean>>(),
  client: null as null | {
    getDirectorySuggestions: ReturnType<typeof vi.fn>;
    searchGithubRepositories: ReturnType<typeof vi.fn>;
    createProjectDirectory: ReturnType<typeof vi.fn>;
  },
  localServerId: null as string | null,
  isElectron: false,
  shortcutsAvailable: true,
  recommendedPaths: [] as string[],
  openProject: vi.fn(),
  cloneGithubProject: vi.fn(),
  pickDirectory: vi.fn(),
  acceptProjectSnapshot: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  useHostRuntimeConnectionStatuses: () => mocks.statuses,
  useHostRuntimeClient: (serverId: string) => (serverId ? mocks.client : null),
  getHostRuntimeStore: () => ({ acceptProjectSnapshot: mocks.acceptProjectSnapshot }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeatureMap: (_hostIds: string[], feature: string) => {
    const existing = mocks.features.get(feature);
    if (existing) return existing;
    const empty = new Map<string, boolean>();
    mocks.features.set(feature, empty);
    return empty;
  },
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: (serverId: string) => serverId !== "" && serverId === mocks.localServerId,
  useLocalDaemonServerId: () => mocks.localServerId,
}));
vi.mock("@/hooks/use-open-project", () => ({
  useOpenProject: () => mocks.openProject,
  useCloneGithubProject: () => mocks.cloneGithubProject,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useRecommendedProjectPaths: () => mocks.recommendedPaths,
}));
vi.mock("@/desktop/pick-directory", () => ({ pickDirectory: mocks.pickDirectory }));
vi.mock("@/keyboard/availability", () => ({
  useKeyboardShortcutsAvailable: () => mocks.shortcutsAvailable,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => mocks.isElectron,
}));
// The shared icon stub does not list this icon.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  FolderOpen: () => null,
}));

const WAIT = { timeout: 5000 };

function project(path: string, name: string) {
  return {
    projectId: `project:${path}`,
    projectDisplayName: name,
    projectRootPath: path,
    projectKind: "git" as const,
  };
}

function workspaceRoute(serverId: string, path: string, name: string) {
  return buildNewWorkspaceRoute({
    serverId,
    projectId: `project:${path}`,
    sourceDirectory: path,
    displayName: name,
  });
}

function useHostsWith(
  hosts: Array<{ serverId: string; label: string; offline?: boolean; features?: Feature[] }>,
) {
  mocks.hosts = hosts.map(({ serverId, label }) => ({ serverId, label }));
  mocks.statuses = new Map(
    hosts.map((host) => [host.serverId, host.offline ? "offline" : "online"]),
  );
  mocks.features = new Map(
    ALL_FEATURES.map((feature) => [
      feature,
      new Map(
        hosts.map((host) => [host.serverId, (host.features ?? ALL_FEATURES).includes(feature)]),
      ),
    ]),
  );
}

function renderFlow(preferredHostId?: string) {
  const onClose = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <AddProjectFlow request={{ id: 1, preferredHostId } as never} onClose={onClose} />
    </QueryClientProvider>
  );
  const view = render(element());
  return { onClose, rerender: () => view.rerender(element()) };
}

function pageKind(): string {
  const page = document.querySelector('[data-testid^="add-project-flow-page-"]');
  return page?.getAttribute("data-testid")?.replace("add-project-flow-page-", "") ?? "";
}

function rowTestIds(prefix: string): string[] {
  return Array.from(document.querySelectorAll(`[data-testid^="add-project-flow-${prefix}-"]`)).map(
    (node) => node.getAttribute("data-testid")?.replace(`add-project-flow-${prefix}-`, "") ?? "",
  );
}

function pathRows(): string[] {
  return rowTestIds("path").map((id) => decodeURIComponent(id));
}

function pathRow(path: string): HTMLElement {
  return screen.getByTestId(`add-project-flow-path-${encodeURIComponent(path)}`);
}

function typeInput(value: string) {
  fireEvent.change(screen.getByTestId("add-project-flow-input"), { target: { value } });
}

function press(key: string) {
  fireEvent.keyDown(document.body, { key });
}

function choose(method: string) {
  fireEvent.click(screen.getByTestId(`add-project-flow-method-${method}`));
}

const HOST = { serverId: "host-a", label: "Studio" };

beforeEach(() => {
  mocks.client = {
    getDirectorySuggestions: vi.fn().mockResolvedValue({ entries: [] }),
    searchGithubRepositories: vi
      .fn()
      .mockResolvedValue({ repositories: [], available: true, error: null }),
    createProjectDirectory: vi.fn(),
  };
  mocks.localServerId = null;
  mocks.isElectron = false;
  mocks.shortcutsAvailable = true;
  mocks.recommendedPaths = [];
  mocks.openProject.mockReset();
  mocks.cloneGithubProject.mockReset();
  mocks.pickDirectory.mockReset();
  mocks.acceptProjectSnapshot.mockReset();
  vi.mocked(router.push).mockClear();
  useHostsWith([HOST]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("choosing a host", () => {
  it("offers to add a host when none is connected", () => {
    useHostsWith([{ serverId: "host-off", label: "Sleeping", offline: true }]);
    const now = vi.spyOn(Date, "now").mockReturnValue(4242);
    const { onClose } = renderFlow();
    expect(pageKind()).toBe("host");
    expect(rowTestIds("host")).toEqual([]);
    const addHost = screen.getByTestId("add-project-flow-add-host");
    expect(addHost.textContent).toBe("Add hostNo connected hosts");
    expect(screen.getByTestId("add-project-flow-footer").textContent).toContain("Close");
    fireEvent.click(addHost);
    expect(onClose).toHaveBeenCalledOnce();
    expect(router.push).toHaveBeenCalledWith("/settings/general?addHost=4242");
    now.mockRestore();
  });

  it("filters connected hosts and moves to the chosen host's methods and back", () => {
    useHostsWith([HOST, { serverId: "host-b", label: "Laptop" }]);
    const { onClose } = renderFlow();
    expect(rowTestIds("host")).toEqual(["host-a", "host-b"]);
    expect(screen.queryByTestId("add-project-flow-back")).toBeNull();

    typeInput("lap");
    expect(rowTestIds("host")).toEqual(["host-b"]);
    typeInput("nothing");
    expect(screen.getByTestId("add-project-flow-empty").textContent).toBe("No connected hosts");
    typeInput("HOST-B");
    fireEvent.click(screen.getByTestId("add-project-flow-host-host-b"));

    expect(pageKind()).toBe("method");
    expect(screen.getByTestId("add-project-flow-title").textContent).toBe("Add projectLaptop");
    expect(screen.getByTestId("add-project-flow-footer").textContent).toContain("Back");
    fireEvent.click(screen.getByTestId("add-project-flow-back"));
    expect(pageKind()).toBe("host");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts on the preferred host, or the only host, and skips the host page", () => {
    useHostsWith([HOST, { serverId: "host-b", label: "Laptop" }]);
    renderFlow("host-b");
    expect(pageKind()).toBe("method");
    expect(screen.getByTestId("add-project-flow-title").textContent).toContain("Laptop");
    cleanup();

    useHostsWith([HOST]);
    renderFlow();
    expect(pageKind()).toBe("method");
    expect(screen.getByTestId("add-project-flow-title").textContent).toContain("Studio");
  });

  it("moves on by itself once the only host connects", () => {
    useHostsWith([{ ...HOST, offline: true }]);
    const view = renderFlow();
    expect(pageKind()).toBe("host");
    useHostsWith([HOST]);
    view.rerender();
    expect(pageKind()).toBe("method");
  });

  it("closes from the first page on Escape and on a backdrop press", () => {
    const { onClose } = renderFlow();
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("add-project-flow-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("choosing how to add a project", () => {
  it("asks for a host update when the host cannot add projects", () => {
    useHostsWith([{ ...HOST, features: ["projectAdd"] }]);
    renderFlow();
    expect(rowTestIds("method")).toEqual([]);
    expect(screen.getByTestId("add-project-flow-empty").textContent).toBe(
      "Update the host to use Add Project.",
    );
  });

  it("disables methods the host does not support and explains why", () => {
    useHostsWith([{ ...HOST, features: ["projectAdd", "stableProjectIdentity"] }]);
    renderFlow();
    expect(rowTestIds("method")).toEqual(["directory-search", "github", "new-directory"]);
    const github = screen.getByTestId("add-project-flow-method-github");
    expect(github.getAttribute("aria-disabled")).toBe("true");
    expect(github.textContent).toContain("Update this host to clone GitHub repositories");
    const create = screen.getByTestId("add-project-flow-method-new-directory");
    expect(create.getAttribute("aria-disabled")).toBe("true");
    expect(create.textContent).toContain("Update this host to create directories");
  });

  it("moves the selection over enabled methods only and opens the active one on Enter", () => {
    useHostsWith([
      { ...HOST, features: ["projectAdd", "stableProjectIdentity", "projectCreateDirectory"] },
    ]);
    renderFlow();
    // Down from the first method skips the disabled GitHub row.
    press("ArrowDown");
    press("Enter");
    expect(pageKind()).toBe("new-directory-parent");
    press("Escape");
    expect(pageKind()).toBe("method");
    press("ArrowUp");
    press("Enter");
    expect(pageKind()).toBe("directory-search");
  });

  it("leaves other keys to the page", () => {
    renderFlow();
    const event = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(pageKind()).toBe("method");
  });

  it("hides the keyboard hints where shortcuts are unavailable", () => {
    mocks.shortcutsAvailable = false;
    renderFlow();
    expect(screen.getByTestId("add-project-flow-footer").textContent).toBe("");
  });
});

describe("browsing for a local directory", () => {
  beforeEach(() => {
    mocks.isElectron = true;
    mocks.localServerId = HOST.serverId;
  });

  it("offers Browse only for the local host in the desktop app", () => {
    renderFlow();
    expect(rowTestIds("method")).toContain("browse");
    cleanup();
    mocks.localServerId = "another-host";
    renderFlow();
    expect(rowTestIds("method")).not.toContain("browse");
  });

  it("adds the picked directory and opens a new workspace for it", async () => {
    mocks.pickDirectory.mockResolvedValue("/Users/me/app");
    mocks.openProject.mockResolvedValue({ ok: true, project: project("/Users/me/app", "app") });
    const { onClose } = renderFlow();
    choose("browse");
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(workspaceRoute("host-a", "/Users/me/app", "app")),
    );
    expect(mocks.openProject).toHaveBeenCalledWith("/Users/me/app");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does nothing when the picker is dismissed", async () => {
    mocks.pickDirectory.mockResolvedValue(null);
    const { onClose } = renderFlow();
    choose("browse");
    await waitFor(() => expect(mocks.pickDirectory).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(mocks.openProject).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByTestId("add-project-flow-error")).toBeNull();
  });

  it("reports a picker failure and a project the host refuses", async () => {
    mocks.pickDirectory.mockRejectedValueOnce(new Error("dialog crashed"));
    renderFlow();
    choose("browse");
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
        "Unable to browse for a directory",
      ),
    );

    mocks.pickDirectory.mockResolvedValueOnce("/gone");
    mocks.openProject.mockResolvedValueOnce({ ok: false, errorCode: "directory_not_found" });
    choose("browse");
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe("Directory not found"),
    );
  });

  it("ignores a second Browse while the picker is open", async () => {
    let finishPick: (path: string | null) => void = () => {};
    mocks.pickDirectory.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPick = resolve;
        }),
    );
    renderFlow();
    choose("browse");
    choose("browse");
    expect(mocks.pickDirectory).toHaveBeenCalledOnce();
    await act(async () => finishPick(null));
  });
});

describe("searching for a directory", () => {
  it("lists matching directories from the host and adds the chosen one", async () => {
    mocks.recommendedPaths = ["/home/me/recent"];
    mocks.client?.getDirectorySuggestions.mockResolvedValue({
      entries: [
        { kind: "directory", path: "/home/me/code/app" },
        { kind: "file", path: "/home/me/code/app.txt" },
      ],
    });
    mocks.openProject.mockResolvedValue({ ok: true, project: project("/home/me/code/app", "app") });
    const { onClose } = renderFlow();
    choose("directory-search");
    expect(pageKind()).toBe("directory-search");
    typeInput("app");
    expect(screen.getByTestId("add-project-flow-loading").textContent).toBe("Loading...");
    await waitFor(() => expect(pathRows()).toEqual(["/home/me/code/app"]), WAIT);
    expect(mocks.client?.getDirectorySuggestions).toHaveBeenLastCalledWith({
      query: "app",
      includeDirectories: true,
      includeFiles: false,
      limit: 30,
    });
    // The home directory is abbreviated in the title and the full path stays underneath.
    expect(pathRow("/home/me/code/app").textContent).toBe("~/code/app/home/me/code/app");

    fireEvent.click(pathRow("/home/me/code/app"));
    expect(screen.getByTestId("add-project-flow-progress").textContent).toBe("Adding project...");
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        workspaceRoute("host-a", "/home/me/code/app", "app"),
      ),
    );
    expect(mocks.openProject).toHaveBeenCalledWith("/home/me/code/app");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("offers a typed absolute path directly", async () => {
    renderFlow();
    choose("directory-search");
    typeInput("/srv/site");
    await waitFor(() => expect(pathRows()).toEqual(["/srv/site"]), WAIT);
    expect(pathRow("/srv/site").textContent).toBe("/srv/siteOpen this path");
  });

  it.each([
    [{ ok: false, errorCode: "directory_not_found" }, "Directory not found"],
    [{ ok: false, errorCode: "boom" }, "Unable to add project"],
  ])("keeps the page and reports why %o was not added", async (result, message) => {
    mocks.openProject.mockResolvedValue(result);
    const { onClose } = renderFlow();
    choose("directory-search");
    typeInput("/srv/site");
    await waitFor(() => expect(pathRows()).toEqual(["/srv/site"]), WAIT);
    press("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(message),
    );
    expect(pathRows()).toEqual(["/srv/site"]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("reports an add that throws, and allows another attempt", async () => {
    mocks.openProject.mockRejectedValueOnce(new Error("socket closed"));
    renderFlow();
    choose("directory-search");
    typeInput("/srv/site");
    await waitFor(() => expect(pathRows()).toEqual(["/srv/site"]), WAIT);
    fireEvent.click(pathRow("/srv/site"));
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
        "Unable to add project",
      ),
    );
    mocks.openProject.mockResolvedValueOnce({ ok: true, project: project("/srv/site", "site") });
    fireEvent.click(pathRow("/srv/site"));
    await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
  });

  it("reports a failed directory search instead of an empty list", async () => {
    mocks.client?.getDirectorySuggestions.mockRejectedValue(new Error("timeout"));
    renderFlow();
    choose("directory-search");
    await waitFor(
      () =>
        expect(screen.getByTestId("add-project-flow-query-error").textContent).toBe(
          "Unable to search directories",
        ),
      WAIT,
    );
    expect(screen.queryByTestId("add-project-flow-empty")).toBeNull();
    expect(pathRows()).toEqual([]);
  });

  it("says so when nothing matches", async () => {
    renderFlow();
    choose("directory-search");
    typeInput("zzz");
    await waitFor(
      () =>
        expect(screen.getByTestId("add-project-flow-empty").textContent).toBe(
          "No matching options",
        ),
      WAIT,
    );
  });
});

describe("cloning from GitHub", () => {
  const repository = {
    id: "repo-1",
    nameWithOwner: "acme/widgets",
    cloneUrl: "https://github.com/acme/widgets.git",
    description: "Widget factory",
    updatedAt: null,
  };

  async function openLocationFor(repositoryTestId: string) {
    choose("github");
    typeInput("acme/widgets");
    await waitFor(() => expect(rowTestIds("repository")).toContain(repositoryTestId), WAIT);
    fireEvent.click(screen.getByTestId(`add-project-flow-repository-${repositoryTestId}`));
    expect(pageKind()).toBe("github-location");
    await waitFor(() => expect(pathRows().length).toBeGreaterThan(0), WAIT);
  }

  it("lists search results, and offers a typed owner/repo over both protocols", async () => {
    mocks.client?.searchGithubRepositories.mockImplementation(async ({ query }) => ({
      repositories: query === "wid" ? [repository] : [],
      available: true,
      error: null,
    }));
    renderFlow();
    choose("github");
    typeInput("wid");
    await waitFor(() => expect(rowTestIds("repository")).toEqual(["repo-1"]), WAIT);
    expect(mocks.client?.searchGithubRepositories).toHaveBeenLastCalledWith({
      query: "wid",
      limit: 30,
    });
    expect(screen.getByTestId("add-project-flow-repository-repo-1").textContent).toBe(
      "acme/widgetsWidget factory",
    );

    typeInput("other/thing");
    await waitFor(
      () =>
        expect(rowTestIds("repository")).toEqual([
          "manual:https:other/thing",
          "manual:ssh:other/thing",
        ]),
      WAIT,
    );
    expect(
      screen.getByTestId("add-project-flow-repository-manual:ssh:other/thing").textContent,
    ).toBe("other/thing via SSHClone owner/repo via SSH");
  });

  it("does not duplicate a search result the query names exactly", async () => {
    mocks.client?.searchGithubRepositories.mockResolvedValue({
      repositories: [repository],
      available: true,
      error: null,
    });
    renderFlow();
    choose("github");
    typeInput("ACME/Widgets");
    await waitFor(() => expect(screen.queryByTestId("add-project-flow-loading")).toBeNull(), WAIT);
    expect(rowTestIds("repository")).toEqual(["repo-1"]);
  });

  it.each([
    [{ repositories: [], available: false, error: null }, "GitHub search is unavailable"],
    [
      { repositories: [], available: true, error: "rate limited" },
      "Unable to search GitHub repositories: rate limited",
    ],
  ])("keeps manual entry usable when search answers %o", async (payload, message) => {
    mocks.client?.searchGithubRepositories.mockResolvedValue(payload);
    renderFlow();
    choose("github");
    typeInput("acme/widgets");
    await waitFor(
      () => expect(screen.getByTestId("add-project-flow-query-error").textContent).toBe(message),
      WAIT,
    );
    expect(rowTestIds("repository")).toEqual([
      "manual:https:acme/widgets",
      "manual:ssh:acme/widgets",
    ]);
  });

  it("reports a search request that fails", async () => {
    mocks.client?.searchGithubRepositories.mockRejectedValue(new Error("offline"));
    renderFlow();
    choose("github");
    await waitFor(
      () =>
        expect(screen.getByTestId("add-project-flow-query-error").textContent).toBe(
          "Unable to search GitHub repositories",
        ),
      WAIT,
    );
  });

  it("accepts only a typed repository on a host without GitHub search", async () => {
    useHostsWith([
      { ...HOST, features: ["projectAdd", "stableProjectIdentity", "projectGithubClone"] },
    ]);
    renderFlow();
    expect(screen.getByTestId("add-project-flow-method-github").textContent).toContain(
      "Enter a GitHub URL or owner/repo",
    );
    choose("github");
    expect(screen.getByTestId("add-project-flow-empty").textContent).toBe(
      "Enter a GitHub URL or owner/repo",
    );
    typeInput("git@github.com:acme/widgets.git");
    expect(rowTestIds("repository")).toEqual(["manual:git@github.com:acme/widgets.git"]);
    expect(
      screen.getByTestId("add-project-flow-repository-manual:git@github.com:acme/widgets.git")
        .textContent,
    ).toBe("acme/widgetsClone this repository URL");
    expect(mocks.client?.searchGithubRepositories).not.toHaveBeenCalled();
  });

  it("clones into the chosen parent, shows progress, and opens the cloned project", async () => {
    useHostsWith([{ serverId: "host-clone", label: "Builder" }]);
    mocks.recommendedPaths = ["/work/widgets", "/work/other"];
    let reportProgress: (progress: unknown) => void = () => {};
    let finishClone: (result: unknown) => void = () => {};
    mocks.cloneGithubProject.mockImplementation(
      (_url: string, _parent: string, _protocol: unknown, onProgress: (p: unknown) => void) => {
        reportProgress = onProgress;
        return new Promise((resolve) => {
          finishClone = resolve;
        });
      },
    );
    const { onClose } = renderFlow();
    await openLocationFor("manual:ssh:acme/widgets");
    expect(screen.getByTestId("add-project-flow-title").textContent).toBe(
      "Choose destinationBuilder",
    );
    // A destination that already exists cannot be chosen.
    const existing = pathRow("/work/widgets");
    expect(existing.getAttribute("aria-disabled")).toBe("true");
    expect(existing.textContent).toContain("Already exists");
    expect(pathRows().slice(0, 2)).toEqual(["/work/widgets", "~/dev/widgets"]);

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    fireEvent.click(pathRow("~/dev/widgets"));
    expect(mocks.cloneGithubProject).toHaveBeenCalledWith(
      "acme/widgets",
      "~/dev",
      "ssh",
      expect.any(Function),
    );
    const progress = screen.getByTestId("add-project-flow-progress");
    expect(progress.textContent).toContain("Starting clone...");
    expect(progress.textContent).toContain("acme/widgets into ~/dev/widgets");
    expect(screen.queryByTestId("add-project-flow-progress-bar")).toBeNull();
    expect(screen.getByTestId("add-project-flow-progress-elapsed").textContent).toBe("0s");

    act(() => {
      reportProgress({ phase: "receiving", percent: 42 });
      vi.advanceTimersByTime(3000); // virtual time
    });
    expect(progress.textContent).toContain("Receiving objects...");
    expect(screen.getByTestId("add-project-flow-progress-percent").textContent).toBe("42%");
    const fill = screen.getByTestId("add-project-flow-progress-bar").firstElementChild;
    expect((fill as HTMLElement).style.width).toBe("42%");
    expect(screen.getByTestId("add-project-flow-progress-elapsed").textContent).toBe("3s");
    // A second submission while cloning is ignored.
    press("Enter");
    expect(mocks.cloneGithubProject).toHaveBeenCalledOnce();

    vi.useRealTimers();
    await act(async () => finishClone({ ok: true, project: project("~/dev/widgets", "widgets") }));
    expect(router.push).toHaveBeenCalledWith(
      workspaceRoute("host-clone", "~/dev/widgets", "widgets"),
    );
    expect(onClose).toHaveBeenCalledOnce();

    // The parent used last is offered first for the next clone on this host.
    cleanup();
    mocks.recommendedPaths = [];
    renderFlow();
    await openLocationFor("manual:https:acme/widgets");
    expect(pathRows()[0]).toBe("~/dev/widgets");
  });

  it("filters the destination list by the typed parent", async () => {
    renderFlow();
    await openLocationFor("manual:https:acme/widgets");
    typeInput("/srv/git");
    await waitFor(() => expect(pathRows()).toEqual(["/srv/git/widgets"]), WAIT);
    expect(pathRow("/srv/git/widgets").textContent).toBe(
      "/srv/git/widgetsParent directory: /srv/git",
    );
  });

  it.each([
    [() => Promise.resolve({ ok: false, error: "auth failed" }), ": auth failed"],
    [() => Promise.resolve({ ok: false, error: null }), ""],
    [() => Promise.reject(new Error("disk full")), ": disk full"],
    [() => Promise.reject("nope"), ""],
  ])("returns to the destinations when the clone fails (%#)", async (outcome, detail) => {
    mocks.cloneGithubProject.mockImplementation(outcome);
    const { onClose } = renderFlow();
    await openLocationFor("manual:https:acme/widgets");
    fireEvent.click(pathRow("~/src/widgets"));
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
        `Unable to clone repository${detail}`,
      ),
    );
    expect(pathRows()).toContain("~/src/widgets");
    expect(screen.queryByTestId("add-project-flow-progress")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("creating a new directory", () => {
  async function openNamePage(parent = "/srv/projects") {
    choose("new-directory");
    expect(pageKind()).toBe("new-directory-parent");
    typeInput(parent);
    await waitFor(() => expect(pathRows()).toEqual([parent]), WAIT);
    expect(pathRow(parent).textContent).toBe(`${parent}Use this parent`);
    fireEvent.click(pathRow(parent));
    expect(pageKind()).toBe("new-directory-name");
  }

  it("previews the path, creates the directory and opens its project", async () => {
    const created = project("/srv/projects/site", "site");
    mocks.client?.createProjectDirectory.mockResolvedValue({ project: created, error: null });
    const { onClose } = renderFlow();
    await openNamePage();
    expect(screen.queryByTestId("add-project-flow-path-preview")).toBeNull();
    expect(screen.queryByTestId("add-project-flow-empty")).toBeNull();
    typeInput(" site ");
    expect(screen.getByTestId("add-project-flow-path-preview").textContent).toBe(
      "/srv/projects/site",
    );
    press("Enter");
    expect(screen.getByTestId("add-project-flow-progress").textContent).toBe(
      "Creating directory...",
    );
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        workspaceRoute("host-a", "/srv/projects/site", "site"),
      ),
    );
    expect(mocks.client?.createProjectDirectory).toHaveBeenCalledWith({
      parentPath: "/srv/projects",
      name: "site",
    });
    expect(mocks.acceptProjectSnapshot).toHaveBeenCalledWith(
      "host-a",
      expect.objectContaining({ projectId: created.projectId }),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("offers known parents from recent projects", async () => {
    mocks.recommendedPaths = ["/home/me/code/app"];
    renderFlow();
    choose("new-directory");
    await waitFor(() => expect(pathRows()).toEqual(["/home/me/code/app"]), WAIT);
    expect(pathRow("/home/me/code/app").textContent).toBe("~/code/app/home/me/code/app");
  });

  it.each(["", "  ", ".", "..", "a/b", "a\\b"])("rejects the name %j", async (name) => {
    renderFlow();
    await openNamePage();
    typeInput(name);
    press("Enter");
    expect(screen.getByTestId("add-project-flow-error").textContent).toBe("Enter a directory name");
    expect(mocks.client?.createProjectDirectory).not.toHaveBeenCalled();
  });

  it("reports why the host could not create the directory", async () => {
    const create = mocks.client?.createProjectDirectory;
    renderFlow();
    await openNamePage();
    typeInput("site");

    create?.mockResolvedValueOnce({ project: null, error: "already exists" });
    press("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
        "Unable to create directory: already exists",
      ),
    );
    create?.mockResolvedValueOnce({ project: null, error: null });
    press("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
        "Unable to create directory",
      ),
    );
    create?.mockRejectedValueOnce(new Error("offline"));
    press("Enter");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.getByTestId("add-project-flow-error").textContent).toBe(
        "Unable to create directory",
      ),
    );
    expect(mocks.acceptProjectSnapshot).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the typed name when going back to the parent and returning", async () => {
    renderFlow();
    await openNamePage();
    typeInput("draft");
    fireEvent.click(screen.getByTestId("add-project-flow-back"));
    expect(pageKind()).toBe("new-directory-parent");
    fireEvent.click(pathRow("/srv/projects"));
    expect((screen.getByTestId("add-project-flow-input") as HTMLInputElement).value).toBe("draft");
  });
});

describe("add project flow host", () => {
  function renderHost() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <AddProjectFlowHost />
      </QueryClientProvider>,
    );
  }

  afterEach(() => {
    act(() => useAddProjectFlowStore.getState().close());
  });

  it("shows the flow only while one is requested, starting on the requested host", () => {
    useHostsWith([HOST, { serverId: "host-b", label: "Laptop" }]);
    renderHost();
    expect(screen.queryByTestId("add-project-flow")).toBeNull();
    act(() => useAddProjectFlowStore.getState().open("host-b"));
    expect(pageKind()).toBe("method");
    expect(screen.getByTestId("add-project-flow-title").textContent).toContain("Laptop");
    press("Escape");
    expect(useAddProjectFlowStore.getState().request).toBeNull();
    expect(screen.queryByTestId("add-project-flow")).toBeNull();
  });

  it("starts each request from the beginning", () => {
    renderHost();
    act(() => useAddProjectFlowStore.getState().open());
    choose("directory-search");
    expect(pageKind()).toBe("directory-search");
    act(() => useAddProjectFlowStore.getState().open());
    expect(pageKind()).toBe("method");
  });
});
