// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { BaseBranchSwitcher } from "./base-branch-switcher";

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

const runtime = vi.hoisted(() => ({
  connected: true,
  client: null as Record<string, unknown> | null,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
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
    disabled,
    accessibilityLabel,
  }: {
    testID: string;
    label: string;
    open: boolean;
    onPress: () => void;
    disabled?: boolean;
    accessibilityLabel: string;
  }) => (
    <button
      data-testid={testID}
      aria-label={accessibilityLabel}
      aria-expanded={open}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
// The real picker closes itself after a choice; the stand-in does the same.
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (props: ComboboxMockProps) =>
    props.open ? (
      <div role="listbox" aria-label={props.title}>
        <input
          data-testid="base-branch-filter"
          placeholder={props.searchable ? props.searchPlaceholder : ""}
          onChange={(event) => props.onSearchQueryChange(event.target.value)}
        />
        {props.options.length === 0 ? (
          <p data-testid="base-branch-empty">{props.emptyText}</p>
        ) : null}
        {props.options.map((option) => (
          <div key={option.id}>
            {props.renderOption({
              option,
              selected: option.id === props.value,
              active: false,
              onPress: () => {
                props.onSelect(option.id);
                props.onOpenChange(false);
              },
            })}
          </div>
        ))}
      </div>
    ) : null,
  ComboboxItem: ({
    label,
    selected,
    onPress,
  }: {
    label: string;
    selected: boolean;
    onPress: () => void;
  }) => (
    <button role="option" aria-selected={selected} onClick={onPress}>
      {label}
    </button>
  ),
}));

type Suggestions = (options: { cwd: string; query?: string; limit?: number }) => Promise<{
  branches: string[];
  error: string | null;
}>;

function renderSwitcher(
  getBranchSuggestions: Suggestions,
  props: Partial<React.ComponentProps<typeof BaseBranchSwitcher>> = {},
) {
  runtime.client = { getBranchSuggestions };
  const onSelect = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BaseBranchSwitcher
        serverId="server-1"
        cwd="/repo"
        selected="main"
        onSelect={onSelect}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onSelect };
}

function trigger(): HTMLElement {
  return screen.getByTestId("changes-base-branch-switcher");
}

function option(name: string): HTMLElement {
  return screen.getByRole("option", { name });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  runtime.connected = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BaseBranchSwitcher trigger", () => {
  it("names the base branch and asks the host for nothing until it is opened", () => {
    const suggestions = vi.fn<Suggestions>(async () => ({ branches: ["main"], error: null }));
    renderSwitcher(suggestions);

    expect(trigger().textContent).toBe("main");
    expect(trigger().getAttribute("aria-label")).toBe("Base branch: main. Press to change it.");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("tooltip").textContent).toBe("Change base branch");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(suggestions).not.toHaveBeenCalled();
  });

  it("waits for a choice on its way to the host before taking another", () => {
    renderSwitcher(async () => ({ branches: ["main"], error: null }), { pending: true });

    fireEvent.click(trigger());

    expect((trigger() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("falls back to its own name while the host reports no base", () => {
    renderSwitcher(async () => ({ branches: [], error: null }), { selected: null });

    expect(trigger().textContent).toBe("Base branch");
    expect(trigger().getAttribute("aria-label")).toBe("Base branch");
  });
});

describe("BaseBranchSwitcher list", () => {
  it("lists the host's branches with the current base selected", async () => {
    const suggestions = vi.fn<Suggestions>(async () => ({
      branches: ["main", "develop"],
      error: null,
    }));
    renderSwitcher(suggestions);

    fireEvent.click(trigger());

    expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Base branch");
    expect(screen.getByTestId("base-branch-empty").textContent).toBe("Loading branches...");
    await waitFor(() => expect(option("develop").getAttribute("aria-selected")).toBe("false"));
    expect(option("main").getAttribute("aria-selected")).toBe("true");
    expect(suggestions).toHaveBeenCalledWith({ cwd: "/repo", limit: 30 });
  });

  it("hands the chosen branch to the checkout and closes", async () => {
    const { onSelect } = renderSwitcher(async () => ({
      branches: ["main", "develop"],
      error: null,
    }));
    fireEvent.click(trigger());

    fireEvent.click(await screen.findByRole("option", { name: "develop" }));

    expect(onSelect).toHaveBeenCalledWith("develop");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("records the branch already shown, which may stand in for a base that no longer exists", async () => {
    const { onSelect } = renderSwitcher(async () => ({
      branches: ["main", "develop"],
      error: null,
    }));
    fireEvent.click(trigger());

    fireEvent.click(await screen.findByRole("option", { name: "main" }));

    expect(onSelect).toHaveBeenCalledWith("main");
  });

  it("keeps saying it is loading while the host answers a filter the shown rows do not match", async () => {
    let release: (value: { branches: string[]; error: null }) => void = () => undefined;
    const suggestions = vi.fn<Suggestions>(({ query }) =>
      query
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Promise.resolve({ branches: [], error: null }),
    );
    renderSwitcher(suggestions);
    fireEvent.click(trigger());
    await waitFor(() =>
      expect(screen.getByTestId("base-branch-empty").textContent).toBe("No branches found."),
    );

    fireEvent.change(screen.getByTestId("base-branch-filter"), { target: { value: "rel" } });

    await waitFor(() =>
      expect(screen.getByTestId("base-branch-empty").textContent).toBe("Loading branches..."),
    );
    release({ branches: ["release/2.0"], error: null });
    await screen.findByRole("option", { name: "release/2.0" });
  });

  it("asks the host to filter by the typed text", async () => {
    const suggestions = vi.fn<Suggestions>(async ({ query }) => ({
      branches: query ? ["release/2.0"] : ["main"],
      error: null,
    }));
    renderSwitcher(suggestions);
    fireEvent.click(trigger());
    await screen.findByRole("option", { name: "main" });

    fireEvent.change(screen.getByTestId("base-branch-filter"), { target: { value: " rel " } });

    await screen.findByRole("option", { name: "release/2.0" });
    expect(suggestions).toHaveBeenLastCalledWith({ cwd: "/repo", limit: 30, query: "rel" });
    await waitFor(() => expect(screen.queryByRole("option", { name: "main" })).toBeNull());
  });

  it("says so when nothing matches", async () => {
    renderSwitcher(async () => ({ branches: [], error: null }));
    fireEvent.click(trigger());

    await waitFor(() =>
      expect(screen.getByTestId("base-branch-empty").textContent).toBe("No branches found."),
    );
  });

  it("reports a host that cannot list branches", async () => {
    renderSwitcher(async () => ({ branches: [], error: "not a git repository" }));
    fireEvent.click(trigger());

    await waitFor(() =>
      expect(screen.getByTestId("base-branch-empty").textContent).toBe("Couldn't load branches"),
    );
  });

  it("does not ask a disconnected host, and says the list is unavailable", () => {
    runtime.connected = false;
    const suggestions = vi.fn<Suggestions>(async () => ({ branches: [], error: null }));
    renderSwitcher(suggestions);
    fireEvent.click(trigger());

    expect(suggestions).not.toHaveBeenCalled();
    expect(screen.getByTestId("base-branch-empty").textContent).toBe("Couldn't load branches");
  });
});
