/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenInFileManagerMenuItem } from "./menu-item";

const mocks = vi.hoisted(() => ({
  isElectron: true,
  listTargets: vi.fn(),
  openTarget: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/constants/platform", () => ({ getIsElectron: () => mocks.isElectron }));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => ({
    editor: { listTargets: mocks.listTargets, openTarget: mocks.openTarget },
  }),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("lucide-react-native", () => ({ FolderOpen: () => null }));

interface MenuItemProps {
  children: ReactNode;
  onSelect: () => void;
  testID: string;
}

vi.mock("@/components/ui/context-menu", () => ({
  ContextMenuItem: ({ children, onSelect, testID }: MenuItemProps) => (
    <button data-testid={testID} data-surface="context" onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({ children, onSelect, testID }: MenuItemProps) => (
    <button data-testid={testID} data-surface="dropdown" onClick={onSelect}>
      {children}
    </button>
  ),
}));

const targets = [
  { id: "vscode", label: "VS Code", kind: "editor", icon: { kind: "symbol", name: "terminal" } },
  { id: "finder", label: "Finder", kind: "file-manager", icon: { kind: "symbol", name: "folder" } },
];

let queryClient: QueryClient;

function renderItem(props: { path?: string | null; surface?: "context" | "dropdown" }) {
  return render(
    <QueryClientProvider client={queryClient}>
      <OpenInFileManagerMenuItem testID="open-folder" {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.isElectron = true;
  mocks.listTargets.mockReset().mockResolvedValue(targets);
  mocks.openTarget.mockReset().mockResolvedValue(undefined);
  mocks.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("open folder in the file manager", () => {
  it.each(["context", "dropdown"] as const)(
    "opens the trimmed path in the file manager from the %s menu",
    async (surface) => {
      renderItem({ path: "  /repos/app  ", surface });

      const item = await screen.findByTestId("open-folder");
      expect(item.getAttribute("data-surface")).toBe(surface);
      expect(item.textContent).toBe("sidebar.project.actions.openFolder");
      fireEvent.click(item);

      await waitFor(() =>
        expect(mocks.openTarget).toHaveBeenCalledWith({
          editorId: "finder",
          workspacePath: "/repos/app",
        }),
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
    },
  );

  it("uses the dropdown surface by default and reports a failed open", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.openTarget.mockRejectedValue(new Error("no such directory"));
    renderItem({ path: "/repos/app" });

    const item = await screen.findByTestId("open-folder");
    expect(item.getAttribute("data-surface")).toBe("dropdown");
    fireEvent.click(item);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("sidebar.project.actions.openFolderFailed"),
    );
    expect(warn).toHaveBeenCalledWith("[open-in-file-manager] open failed", expect.any(Error));
  });

  it("is hidden when the desktop offers no file manager", async () => {
    mocks.listTargets.mockResolvedValue([targets[0]]);
    renderItem({ path: "/repos/app" });

    await waitFor(() => expect(mocks.listTargets).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId("open-folder")).toBeNull();
  });

  it.each([
    ["outside the desktop app", false, "/repos/app"],
    ["without a path", true, null],
    ["for a blank path", true, "   "],
  ])("is hidden and lists no targets %s", (_name, isElectron, path) => {
    mocks.isElectron = isElectron;
    renderItem({ path });

    expect(screen.queryByTestId("open-folder")).toBeNull();
    expect(mocks.listTargets).not.toHaveBeenCalled();
  });
});
