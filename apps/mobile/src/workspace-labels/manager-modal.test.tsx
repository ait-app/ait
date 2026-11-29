// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { WorkspaceLabelDefinition } from "@ait/protocol/workspace-labels";
import { useWorkspaceLabels, workspaceLabels, type WorkspaceLabelHostSnapshot } from "./index";
import { WorkspaceLabelManagerModal } from "./manager-modal";

const mocks = vi.hoisted(() => ({
  hosts: { current: [] as { serverId: string; label: string }[] },
  compact: { current: false },
  confirmDialog: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => mocks.hosts.current }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact.current,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    footer,
    children,
    testID,
  }: {
    visible: boolean;
    header: {
      title: string;
      back?: { onPress: () => void };
      search?: {
        onChange: (value: string) => void;
        resetKey?: number;
        placeholder?: string;
        testID?: string;
      };
    };
    footer?: ReactNode;
    children: ReactNode;
    testID: string;
  }) =>
    visible ? (
      <div data-testid={testID}>
        <h2>{header.title}</h2>
        {header.back ? <button data-testid="sheet-back" onClick={header.back.onPress} /> : null}
        {header.search ? (
          <input
            key={header.search.resetKey}
            data-testid={header.search.testID}
            placeholder={header.search.placeholder}
            onChange={(event) => header.search?.onChange(event.target.value)}
          />
        ) : null}
        {children}
        {footer}
      </div>
    ) : null,
}));
vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({
    hosts,
    selectedHost,
    onSelectHost,
    hostOptionTestID,
  }: {
    hosts: { serverId: string; label: string }[];
    selectedHost: string;
    onSelectHost: (serverId: string) => void;
    hostOptionTestID: (serverId: string) => string;
  }) => (
    <div data-testid="host-filter" data-selected={selectedHost}>
      {hosts.map((host) => (
        <button
          key={host.serverId}
          data-testid={hostOptionTestID(host.serverId)}
          onClick={() => onSelectHost(host.serverId)}
        >
          {host.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    loading,
    testID,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
  }) => (
    <button
      data-testid={testID}
      data-loading={String(Boolean(loading))}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FormTextInput: ({
    initialValue,
    resetKey,
    onChangeText,
    onSubmitEditing,
    editable,
    testID,
  }: {
    initialValue: string;
    resetKey: string;
    onChangeText: (text: string) => void;
    onSubmitEditing: () => void;
    editable: boolean;
    testID: string;
  }) => (
    <input
      key={resetKey}
      data-testid={testID}
      defaultValue={initialValue}
      disabled={!editable}
      onChange={(event) => onChangeText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing();
      }}
    />
  ),
}));

const urgent: WorkspaceLabelDefinition = { name: "Urgent", color: "red" };
const blocked: WorkspaceLabelDefinition = { name: "Blocked", color: "amber" };

function setHost(host: Partial<WorkspaceLabelHostSnapshot> & { serverId: string }) {
  useWorkspaceLabels.getState().setHost({ status: "online", error: null, labels: [], ...host });
}

function renderModal(visible = true) {
  const onClose = vi.fn();
  const view = render(<WorkspaceLabelManagerModal visible={visible} onClose={onClose} />);
  return {
    ...view,
    setVisible: (next: boolean) =>
      view.rerender(<WorkspaceLabelManagerModal visible={next} onClose={onClose} />),
  };
}

function labelNames(): string[] {
  return Array.from(
    document.querySelectorAll('[data-testid^="workspace-label-manager-label-"]'),
    (row) => row.textContent ?? "",
  );
}

function openEdit(name: string) {
  fireEvent.click(screen.getByTestId(`workspace-label-manager-edit-${name}`));
}

let update: MockInstance<typeof workspaceLabels.update>;
let inspectDelete: MockInstance<typeof workspaceLabels.inspectDelete>;
let deleteLabel: MockInstance<typeof workspaceLabels.delete>;

beforeEach(() => {
  mocks.hosts.current = [{ serverId: "host-a", label: "Laptop" }];
  mocks.compact.current = false;
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
  useWorkspaceLabels.setState({ hosts: {} });
  setHost({ serverId: "host-a", labels: [urgent, blocked] });
  update = vi.spyOn(workspaceLabels, "update").mockResolvedValue({} as never);
  inspectDelete = vi
    .spyOn(workspaceLabels, "inspectDelete")
    .mockResolvedValue({ affectedWorkspaceCount: 3 } as never);
  deleteLabel = vi.spyOn(workspaceLabels, "delete").mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("WorkspaceLabelManagerModal", () => {
  it("lists the host's labels and narrows them by the header search", () => {
    renderModal();

    expect(screen.getByText("workspaceLabels.manage.title")).toBeTruthy();
    expect(labelNames()).toEqual(["Urgent", "Blocked"]);
    // One host needs no host switcher.
    expect(screen.queryByTestId("host-filter")).toBeNull();

    fireEvent.change(screen.getByTestId("workspace-label-manager-search"), {
      target: { value: " BLOCK " },
    });
    expect(labelNames()).toEqual(["Blocked"]);

    fireEvent.change(screen.getByTestId("workspace-label-manager-search"), {
      target: { value: "nothing" },
    });
    expect(labelNames()).toEqual([]);
    expect(screen.getByText("workspaceLabels.manage.empty")).toBeTruthy();
  });

  it("switches between hosts and explains a host that cannot be edited", () => {
    mocks.hosts.current = [
      { serverId: "host-a", label: "Laptop" },
      { serverId: "host-b", label: "" },
      { serverId: "host-c", label: "Old server" },
    ];
    setHost({ serverId: "host-c", status: "unsupported", error: "labels are not available" });
    renderModal();

    expect(screen.getByTestId("host-filter").getAttribute("data-selected")).toBe("host-a");
    expect(labelNames()).toEqual(["Urgent", "Blocked"]);

    // A host that never reported a catalog is offline with nothing to list.
    fireEvent.click(screen.getByTestId("workspace-label-manager-host-host-b"));
    expect(screen.getByTestId("host-filter").getAttribute("data-selected")).toBe("host-b");
    expect(labelNames()).toEqual([]);
    expect(screen.getByText("workspaceLabels.manage.offline")).toBeTruthy();
    expect(screen.queryByTestId("workspace-label-manager-error")).toBeNull();

    fireEvent.click(screen.getByTestId("workspace-label-manager-host-host-c"));
    expect(screen.getByText("workspaceLabels.manage.updateHost")).toBeTruthy();
    expect(screen.getByTestId("workspace-label-manager-error").textContent).toBe(
      "labels are not available",
    );
  });

  it("keeps the pencil out of reach of an offline host's labels", () => {
    setHost({ serverId: "host-a", status: "offline", labels: [urgent] });
    renderModal();

    const pencil = screen.getByTestId("workspace-label-manager-edit-Urgent");
    expect(pencil.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pencil);
    expect(screen.queryByTestId("workspace-label-manager-name")).toBeNull();
  });

  it("reveals the pencil on hover with a pointer, and always on a compact layout", () => {
    const view = renderModal();
    const row = screen.getByTestId("workspace-label-manager-label-Urgent");
    const pencil = screen.getByTestId("workspace-label-manager-edit-Urgent");
    expect(pencil.getAttribute("aria-label")).toBe(
      'workspaceLabels.manage.editLabel {"name":"Urgent"}',
    );
    expect(pencil.style.opacity).toBe("0");

    fireEvent.pointerEnter(row);
    expect(pencil.style.opacity).toBe("");
    fireEvent.pointerLeave(row);
    expect(pencil.style.opacity).toBe("0");
    view.unmount();

    mocks.compact.current = true;
    renderModal();
    expect(screen.getByTestId("workspace-label-manager-edit-Urgent").style.opacity).toBe("");
  });

  it("saves a renamed, recoloured label as one update and returns to the list", async () => {
    update.mockImplementation(async () => {
      setHost({ serverId: "host-a", labels: [{ name: "Critical", color: "sky" }, blocked] });
      return {} as never;
    });
    renderModal();
    openEdit("Urgent");

    expect(screen.getByText("workspaceLabels.manage.edit")).toBeTruthy();
    expect(screen.queryByTestId("workspace-label-manager-search")).toBeNull();
    const name = screen.getByTestId<HTMLInputElement>("workspace-label-manager-name");
    const save = screen.getByTestId<HTMLButtonElement>("workspace-label-manager-save");
    expect(name.value).toBe("Urgent");
    expect(screen.getByTestId("workspace-label-swatch-red").getAttribute("aria-checked")).toBe(
      "true",
    );
    // Nothing changed yet, so there is nothing to save.
    expect(save.disabled).toBe(true);

    fireEvent.change(name, { target: { value: "  Critical " } });
    fireEvent.click(screen.getByTestId("workspace-label-swatch-sky"));
    expect(screen.getByTestId("workspace-label-swatch-sky").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByTestId("workspace-label-swatch-red").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(labelNames()).toEqual(["Critical", "Blocked"]));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      serverId: "host-a",
      name: "Urgent",
      newName: "Critical",
      color: "sky",
    });
    expect(screen.getByText("workspaceLabels.manage.title")).toBeTruthy();
  });

  it("submits from the name field and sends only what changed", async () => {
    renderModal();
    openEdit("Blocked");

    fireEvent.click(screen.getByTestId("workspace-label-swatch-teal"));
    fireEvent.keyDown(screen.getByTestId("workspace-label-manager-name"), { key: "Enter" });

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ serverId: "host-a", name: "Blocked", color: "teal" }),
    );
  });

  it("locks the edit view while saving, then keeps the draft and shows a readable error", async () => {
    let failUpdate: (error: unknown) => void = () => undefined;
    update.mockReturnValue(
      new Promise((_resolve, reject) => {
        failUpdate = reject;
      }) as never,
    );
    renderModal();
    openEdit("Urgent");
    fireEvent.change(screen.getByTestId("workspace-label-manager-name"), {
      target: { value: "Blocked" },
    });
    fireEvent.click(screen.getByTestId("workspace-label-manager-save"));

    const save = screen.getByTestId<HTMLButtonElement>("workspace-label-manager-save");
    await waitFor(() => expect(save.getAttribute("data-loading")).toBe("true"));
    expect(save.disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>("workspace-label-manager-delete").disabled).toBe(
      true,
    );
    expect(screen.getByTestId<HTMLInputElement>("workspace-label-manager-name").disabled).toBe(
      true,
    );
    expect(screen.getByTestId("workspace-label-swatch-sky").getAttribute("aria-disabled")).toBe(
      "true",
    );

    await act(async () => {
      failUpdate(
        Object.assign(
          new Error("A label named Blocked already exists requestType=label.update code=conflict"),
          { requestType: "label.update", code: "conflict" },
        ),
      );
    });

    expect(screen.getByTestId("workspace-label-manager-error").textContent).toBe(
      "A label named Blocked already exists",
    );
    expect(screen.getByTestId<HTMLInputElement>("workspace-label-manager-name").value).toBe(
      "Blocked",
    );
    expect(save.getAttribute("data-loading")).toBe("false");
    expect(save.disabled).toBe(false);
  });

  it("deletes a label only after the user confirms how many workspaces lose it", async () => {
    deleteLabel.mockImplementation(async () => {
      setHost({ serverId: "host-a", labels: [blocked] });
      return {} as never;
    });
    renderModal();
    openEdit("Urgent");

    mocks.confirmDialog.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId("workspace-label-manager-delete"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(1));
    expect(inspectDelete).toHaveBeenCalledWith({ serverId: "host-a", name: "Urgent" });
    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: 'workspaceLabels.manage.deleteTitle {"name":"Urgent"}',
      message: 'workspaceLabels.manage.deleteMessage {"count":3}',
      confirmLabel: "workspaceLabels.manage.delete",
      destructive: true,
    });
    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>("workspace-label-manager-delete").disabled).toBe(
        false,
      ),
    );
    expect(deleteLabel).not.toHaveBeenCalled();
    expect(screen.getByTestId("workspace-label-manager-name")).toBeTruthy();

    fireEvent.click(screen.getByTestId("workspace-label-manager-delete"));
    await waitFor(() => expect(labelNames()).toEqual(["Blocked"]));
    expect(deleteLabel).toHaveBeenCalledWith({ serverId: "host-a", name: "Urgent" });
  });

  it("goes back to the list without saving, and forgets the edit and search when closed", () => {
    const view = renderModal();
    openEdit("Urgent");
    fireEvent.change(screen.getByTestId("workspace-label-manager-name"), {
      target: { value: "Renamed" },
    });
    fireEvent.click(screen.getByTestId("sheet-back"));
    expect(labelNames()).toEqual(["Urgent", "Blocked"]);
    expect(update).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("workspace-label-manager-search"), {
      target: { value: "urg" },
    });
    openEdit("Urgent");
    view.setVisible(false);
    expect(screen.queryByTestId("workspace-label-manager")).toBeNull();

    view.setVisible(true);
    expect(screen.getByText("workspaceLabels.manage.title")).toBeTruthy();
    expect(screen.getByTestId<HTMLInputElement>("workspace-label-manager-search").value).toBe("");
    expect(labelNames()).toEqual(["Urgent", "Blocked"]);
  });
});
