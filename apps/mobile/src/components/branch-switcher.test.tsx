/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { BranchSwitcher } from "@/components/branch-switcher";

interface Option {
  id: string;
  label: string;
}

interface ComboboxMockProps {
  options: Option[];
  value: string;
  open: boolean;
  title: string;
  searchPlaceholder: string;
  emptyText: string;
  searchable: boolean;
  onSelect: (id: string) => void;
  onOpenChange: (open: boolean) => void;
  onSearchQueryChange: (query: string) => void;
  renderOption: (input: {
    option: Option;
    selected: boolean;
    active: boolean;
    onPress: () => void;
  }) => ReactNode;
}

const mocks = vi.hoisted(() => ({
  client: { id: "client" },
  connected: true,
  toast: { error: vi.fn() },
  hookInput: null as null | Record<string, unknown>,
  branchOptions: [] as Array<{ id: string; label: string }>,
  isLoadingBranches: false,
  isOpen: false,
  setIsOpen: vi.fn(),
  setSearchQuery: vi.fn(),
  handleBranchSelect: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => mocks.client,
  useHostRuntimeIsConnected: () => mocks.connected,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => mocks.toast }));
vi.mock("@/hooks/use-branch-switcher", () => ({
  useBranchSwitcher: (input: Record<string, unknown>) => {
    mocks.hookInput = input;
    return {
      branchOptions: mocks.branchOptions,
      isLoadingBranches: mocks.isLoadingBranches,
      isOpen: mocks.isOpen,
      setIsOpen: mocks.setIsOpen,
      setSearchQuery: mocks.setSearchQuery,
      handleBranchSelect: mocks.handleBranchSelect,
    };
  },
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => <span role="tooltip">{children}</span>,
}));
vi.mock("@/components/ui/toolbar-label-trigger", () => ({
  ToolbarLabelSelectTrigger: ({
    testID,
    label,
    open,
    onPress,
    accessibilityLabel,
  }: {
    testID: string;
    label: string;
    open: boolean;
    onPress: () => void;
    accessibilityLabel: string;
  }) => (
    <button
      data-testid={testID}
      aria-label={accessibilityLabel}
      aria-expanded={open}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (props: ComboboxMockProps) =>
    props.open ? (
      <div
        role="listbox"
        aria-label={props.title}
        data-search={props.searchable ? props.searchPlaceholder : ""}
      >
        <button onClick={() => props.onOpenChange(false)}>dismiss</button>
        <input
          aria-label="filter"
          onChange={(event) => props.onSearchQueryChange(event.target.value)}
        />
        {props.options.length === 0 ? <p>{props.emptyText}</p> : null}
        {props.options.map((option) => (
          <div key={option.id}>
            {props.renderOption({
              option,
              selected: option.id === props.value,
              active: false,
              onPress: () => props.onSelect(option.id),
            })}
          </div>
        ))}
      </div>
    ) : null,
  ComboboxItem: ({
    label,
    selected,
    onPress,
    leadingSlot,
  }: {
    label: string;
    selected: boolean;
    onPress: () => void;
    leadingSlot: ReactNode;
  }) => (
    <button role="option" aria-selected={selected} onClick={onPress}>
      {leadingSlot}
      {label}
    </button>
  ),
}));

const queryClient = new QueryClient();

function renderSwitcher(props: Partial<Parameters<typeof BranchSwitcher>[0]> = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <BranchSwitcher
        currentBranchName="main"
        serverId="host-1"
        workspaceId="ws-1"
        workspaceDirectory="/repo"
        isGitCheckout
        {...props}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.connected = true;
  mocks.branchOptions = [];
  mocks.isLoadingBranches = false;
  mocks.isOpen = false;
  mocks.setIsOpen.mockReset();
  mocks.setSearchQuery.mockReset();
  mocks.handleBranchSelect.mockReset();
});

afterEach(cleanup);

describe("branch switcher", () => {
  it("renders nothing for a workspace without a current branch", () => {
    const { container } = renderSwitcher({ currentBranchName: null });
    expect(container.innerHTML).toBe("");
  });

  it("shows the current branch and opens the branch list on press", () => {
    renderSwitcher();
    const trigger = screen.getByTestId("workspace-header-branch-switcher");
    expect(trigger.textContent).toBe("main");
    expect(trigger.getAttribute("aria-label")).toBe(
      "Current branch: main. Press to switch branch.",
    );
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("tooltip").textContent).toBe("Switch workspace branch");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(trigger);
    expect(mocks.setIsOpen).toHaveBeenCalledWith(true);
  });

  it("switches branches for this workspace through its host", () => {
    mocks.connected = false;
    renderSwitcher({ workspaceDirectory: null, isGitCheckout: false, testID: "branches" });
    expect(screen.getByTestId("branches")).toBeTruthy();
    expect(mocks.hookInput).toEqual({
      client: mocks.client,
      normalizedServerId: "host-1",
      normalizedWorkspaceId: "ws-1",
      workspaceDirectory: null,
      currentBranchName: "main",
      isGitCheckout: false,
      isConnected: false,
      toast: mocks.toast,
      queryClient,
    });
  });

  it("lists the branches with the current one selected and switches to the chosen one", () => {
    mocks.isOpen = true;
    mocks.branchOptions = [
      { id: "main", label: "main" },
      { id: "feature/login", label: "feature/login" },
    ];
    renderSwitcher();
    expect(
      screen.getByTestId("workspace-header-branch-switcher").getAttribute("aria-expanded"),
    ).toBe("true");
    const list = screen.getByRole("listbox");
    expect(list.getAttribute("aria-label")).toBe("Switch branch");
    expect(list.dataset.search).toBe("Filter branches...");
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["main", "feature/login"]);
    expect(options.map((option) => option.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
    ]);
    fireEvent.click(options[1] as HTMLElement);
    expect(mocks.handleBranchSelect).toHaveBeenCalledWith("feature/login");
    fireEvent.click(screen.getByText("dismiss"));
    expect(mocks.setIsOpen).toHaveBeenCalledWith(false);
  });

  it("hands the filter text to the host query", () => {
    mocks.isOpen = true;
    renderSwitcher();

    fireEvent.change(screen.getByLabelText("filter"), { target: { value: "rel" } });

    expect(mocks.setSearchQuery).toHaveBeenCalledWith("rel");
  });

  it("says so when the repository has no other branches", () => {
    mocks.isOpen = true;
    renderSwitcher();
    expect(screen.getByText("No branches found.")).toBeTruthy();
  });

  it("says the branches are loading until the host has answered", () => {
    mocks.isOpen = true;
    mocks.isLoadingBranches = true;
    renderSwitcher();

    expect(screen.getByText("Loading branches...")).toBeTruthy();
    expect(screen.queryByText("No branches found.")).toBeNull();
  });
});
