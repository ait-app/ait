// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { useWorkspaceLabels, workspaceLabels, type WorkspaceLabelHostSnapshot } from "./index";
import {
  useWorkspaceLabelMenuPages,
  WORKSPACE_LABEL_PAGE_ID,
  type WorkspaceLabelTarget,
} from "./picker";

const mocks = vi.hoisted(() => ({ goBack: vi.fn() }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/components/ui/menu", () => ({
  menuRowContentInset: () => 12,
  useMenuContext: () => ({ goBack: mocks.goBack }),
  MenuSeparator: () => <hr />,
  MenuHint: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <p data-testid={testID}>{children}</p>
  ),
  MenuItem: ({
    children,
    leading,
    selected,
    disabled,
    status,
    pendingLabel,
    onSelect,
    testID,
  }: {
    children: ReactNode;
    leading?: ReactNode;
    selected?: boolean;
    disabled?: boolean;
    status?: string;
    pendingLabel?: string;
    onSelect: () => void;
    testID: string;
  }) => (
    <button
      data-testid={testID}
      data-status={status}
      aria-checked={Boolean(selected)}
      disabled={disabled}
      onClick={onSelect}
    >
      {leading}
      {status === "pending" && pendingLabel ? pendingLabel : children}
    </button>
  ),
  MenuSubTrigger: ({
    children,
    id,
    disabled,
    testID,
  }: {
    children: ReactNode;
    id: string;
    disabled?: boolean;
    testID: string;
  }) => (
    <button data-testid={testID} data-page={id} disabled={disabled}>
      {children}
    </button>
  ),
  MenuTextField: ({
    onChangeText,
    onSubmitEditing,
    placeholder,
    editable,
    testID,
  }: {
    onChangeText: (text: string) => void;
    onSubmitEditing: () => void;
    placeholder: string;
    editable: boolean;
    testID: string;
  }) => (
    <input
      data-testid={testID}
      placeholder={placeholder}
      disabled={!editable}
      onChange={(event) => onChangeText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing();
      }}
    />
  ),
}));

const target: WorkspaceLabelTarget = {
  serverId: "host-a",
  workspaceId: "ws-1",
  labels: ["urgent"],
};

function setHost(host: Partial<WorkspaceLabelHostSnapshot>) {
  useWorkspaceLabels.getState().setHost({
    serverId: "host-a",
    status: "online",
    error: null,
    labels: [
      { name: "Urgent", color: "red" },
      { name: "Blocked", color: "amber" },
    ],
    ...host,
  });
}

function Pages({ index }: { index: 0 | 1 }) {
  const pages = useWorkspaceLabelMenuPages(target);
  return <section aria-label={pages[index]?.title}>{pages[index]?.content}</section>;
}

function row(name: string): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>(`workspace-label-picker-row-${name}`);
}

let setAssignment: MockInstance<typeof workspaceLabels.setAssignment>;

beforeEach(() => {
  mocks.goBack.mockReset();
  useWorkspaceLabels.setState({ hosts: {} });
  setHost({});
  setAssignment = vi.spyOn(workspaceLabels, "setAssignment").mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useWorkspaceLabelMenuPages", () => {
  it("contributes no pages without a workspace and two pages with one", () => {
    const { result, rerender } = renderHook(
      ({ current }: { current: WorkspaceLabelTarget | null }) =>
        useWorkspaceLabelMenuPages(current),
      { initialProps: { current: null as WorkspaceLabelTarget | null } },
    );
    expect(result.current).toEqual([]);
    const empty = result.current;
    rerender({ current: null });
    expect(result.current === empty).toBe(true);

    rerender({ current: target });
    expect(result.current.map((page) => [page.id, page.title, page.hoverIntent])).toEqual([
      [WORKSPACE_LABEL_PAGE_ID, "workspaceLabels.title", undefined],
      // The page you type into must not open or close on hover.
      ["workspaceLabelsCreate", "workspaceLabels.create", false],
    ]);
  });
});

describe("workspace label assign page", () => {
  it("ticks the labels the workspace carries and toggles one without firing twice", async () => {
    let finish: () => void = () => undefined;
    setAssignment.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({} as never);
      }) as never,
    );
    render(<Pages index={0} />);

    expect(row("Urgent").getAttribute("aria-checked")).toBe("true");
    expect(row("Blocked").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("workspace-label-picker-create").getAttribute("data-page")).toBe(
      "workspaceLabelsCreate",
    );

    fireEvent.click(row("Blocked"));
    fireEvent.click(row("Blocked"));
    expect(row("Blocked").getAttribute("data-status")).toBe("pending");
    expect(row("Urgent").getAttribute("data-status")).toBe("idle");
    expect(setAssignment).toHaveBeenCalledTimes(1);
    expect(setAssignment).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "ws-1",
      label: { name: "Blocked", color: "amber" },
      assigned: true,
    });

    await act(async () => {
      finish();
    });
    expect(row("Blocked").getAttribute("data-status")).toBe("idle");
    expect(screen.queryByTestId("workspace-label-picker-error")).toBeNull();
  });

  it("removes a carried label and reports why a toggle failed", async () => {
    setAssignment.mockRejectedValue(new Error("workspace is archived"));
    render(<Pages index={0} />);

    fireEvent.click(row("Urgent"));

    expect(setAssignment).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "ws-1",
      label: { name: "Urgent", color: "red" },
      assigned: false,
    });
    expect((await screen.findByTestId("workspace-label-picker-error")).textContent).toBe(
      "workspace is archived",
    );
  });

  it("disables assigning and creating while the host is offline", () => {
    setHost({ status: "offline", error: "connection lost" });
    render(<Pages index={0} />);

    expect(screen.getByTestId<HTMLButtonElement>("workspace-label-picker-create").disabled).toBe(
      true,
    );
    // An offline host's catalog is not merged into the projection, so there is nothing to tick.
    expect(document.querySelectorAll('[data-testid^="workspace-label-picker-row-"]').length).toBe(
      0,
    );
    expect(document.querySelector("hr")).toBeNull();
    expect(screen.getByTestId("workspace-label-picker-error").textContent).toBe(
      "workspaceLabels.errors.load",
    );
  });

  it("tells the user to update a host that does not support labels", () => {
    setHost({ status: "unsupported", labels: [] });
    render(<Pages index={0} />);

    expect(screen.getByText("workspaceLabels.updateHostUse")).toBeTruthy();
    expect(screen.queryByTestId("workspace-label-picker-error")).toBeNull();
  });
});

describe("workspace label create page", () => {
  it("creates and assigns a named, coloured label, then returns to the list", async () => {
    let finish: () => void = () => undefined;
    setAssignment.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({} as never);
      }) as never,
    );
    render(<Pages index={1} />);
    const submit = screen.getByTestId<HTMLButtonElement>("workspace-label-picker-create-submit");
    const name = screen.getByTestId<HTMLInputElement>("workspace-label-picker-create-name");

    expect(submit.disabled).toBe(true);
    expect(screen.getByTestId("workspace-label-swatch-violet").getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.change(name, { target: { value: "   " } });
    expect(submit.disabled).toBe(true);

    fireEvent.change(name, { target: { value: "  Needs   review " } });
    fireEvent.click(screen.getByTestId("workspace-label-swatch-teal"));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    expect(submit.textContent).toBe("workspaceLabels.creating");
    expect(name.disabled).toBe(true);
    fireEvent.click(submit);
    expect(setAssignment).toHaveBeenCalledTimes(1);
    expect(setAssignment).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "ws-1",
      label: { name: "Needs review", color: "teal" },
      assigned: true,
    });
    expect(mocks.goBack).not.toHaveBeenCalled();

    await act(async () => {
      finish();
    });
    expect(mocks.goBack).toHaveBeenCalledTimes(1);
    expect(submit.textContent).toBe("workspaceLabels.createConfirm");
  });

  it("submits from the keyboard, and keeps the draft with the reason when creating fails", async () => {
    setAssignment.mockRejectedValue("offline");
    render(<Pages index={1} />);
    const name = screen.getByTestId<HTMLInputElement>("workspace-label-picker-create-name");

    // An empty name is not a label; Enter does nothing.
    fireEvent.keyDown(name, { key: "Enter" });
    expect(setAssignment).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: "Later" } });
    fireEvent.keyDown(name, { key: "Enter" });

    expect((await screen.findByTestId("workspace-label-picker-error")).textContent).toBe(
      "workspaceLabels.errors.update",
    );
    expect(mocks.goBack).not.toHaveBeenCalled();
    await waitFor(() => expect(name.disabled).toBe(false));
    expect(name.value).toBe("Later");
    expect(
      screen.getByTestId<HTMLButtonElement>("workspace-label-picker-create-submit").disabled,
    ).toBe(false);
  });

  it("cannot create while the host is offline", () => {
    setHost({ status: "offline" });
    render(<Pages index={1} />);

    const name = screen.getByTestId<HTMLInputElement>("workspace-label-picker-create-name");
    expect(name.disabled).toBe(true);
    expect(screen.getByTestId("workspace-label-swatch-violet").getAttribute("aria-disabled")).toBe(
      "true",
    );
  });
});
