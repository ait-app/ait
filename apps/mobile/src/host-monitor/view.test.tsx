// @vitest-environment jsdom
import React from "react";
import type { HostSnapshot } from "@ait/protocol/host-monitor";
import { cleanup, configure, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { HostMonitorDetailsMenu, HostMonitorPanel, type HostMonitorViewProps } from "./view";

configure({ defaultHidden: true });

// The shared icon stub lacks the memory icon.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  MemoryStick: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", async () => {
  const ReactModule = await import("react");
  const Menu = ReactModule.createContext({ open: false, onOpenChange: (_open: boolean) => {} });
  return {
    DropdownMenu: ({
      open,
      onOpenChange,
      children,
    }: {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      children: React.ReactNode;
    }) => <Menu.Provider value={{ open, onOpenChange }}>{children}</Menu.Provider>,
    DropdownMenuTrigger: ({
      accessibilityLabel,
      testID,
      children,
    }: {
      accessibilityLabel: string;
      testID: string;
      children: React.ReactNode;
    }) => {
      const menu = ReactModule.useContext(Menu);
      return (
        <button
          type="button"
          aria-label={accessibilityLabel}
          data-testid={testID}
          onClick={() => menu.onOpenChange(!menu.open)}
        >
          {children}
        </button>
      );
    },
    DropdownMenuContent: ({
      sheetTitle,
      testID,
      children,
    }: {
      sheetTitle: string;
      testID: string;
      children: React.ReactNode;
    }) =>
      ReactModule.useContext(Menu).open ? (
        <div role="dialog" aria-label={sheetTitle} data-testid={testID}>
          {children}
        </div>
      ) : null,
  };
});
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({
    open,
    value,
    options,
    title,
    onSelect,
    renderOption,
  }: {
    open: boolean;
    value: string;
    options: { id: string; label: string }[];
    title: string;
    onSelect: (id: string) => void;
    renderOption: (input: {
      option: { id: string; label: string };
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => React.ReactNode;
  }) =>
    open ? (
      <div role="listbox" aria-label={title}>
        {options.map((option) => (
          <React.Fragment key={option.id}>
            {renderOption({
              option,
              selected: option.id === value,
              active: false,
              onPress: () => onSelect(option.id),
            })}
          </React.Fragment>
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
    <button type="button" role="option" aria-selected={selected} onClick={onPress}>
      {label}
    </button>
  ),
}));

const KIB = 1024;
const GIB = 1024 ** 3;
const desktop = { serverId: "a", label: "Desktop" };
const laptop = { serverId: "b", label: "Laptop" };

function sample(at: number, patch: Partial<HostSnapshot["current"]> = {}) {
  return {
    at,
    cpuPercent: 25,
    memoryUsedBytes: 4 * GIB,
    memoryTotalBytes: 16 * GIB,
    rxBytesPerSecond: 2 * KIB,
    txBytesPerSecond: 512,
    ...patch,
  };
}

function snapshot(patch: Partial<HostSnapshot> = {}): HostSnapshot {
  const history = [sample(0), sample(2_000), sample(4_000)];
  return {
    platform: "linux",
    cpuCount: 8,
    uptimeSeconds: 7_300,
    current: history.at(-1)!,
    history,
    disks: [
      { mount: "/", availableBytes: 25 * GIB, totalBytes: 100 * GIB },
      { mount: "/data", availableBytes: 0, totalBytes: 0 },
    ],
    ...patch,
  } as HostSnapshot;
}

function setup(patch: Partial<HostMonitorViewProps> = {}) {
  const props: HostMonitorViewProps = {
    host: desktop,
    hosts: [desktop],
    picked: null,
    onSelect: vi.fn(),
    open: true,
    onOpenChange: vi.fn(),
    connected: true,
    supported: true,
    restricted: false,
    failed: false,
    snapshot: snapshot(),
    onRetry: vi.fn(),
    ...patch,
  };
  return {
    ...render(
      <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
        <HostMonitorDetailsMenu {...props} side="top" align="start" offset={6} />
      </DropdownMenu>,
    ),
    props,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

describe("HostMonitorDetailsMenu", () => {
  it("closes the details from the header", () => {
    const { getByLabelText, props } = setup();

    fireEvent.click(getByLabelText("Close"));
    expect(props.onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("details the live sample: identity, charts, network, disks and footer", () => {
    const { getByTestId, getAllByTestId, getByLabelText, queryByText, queryByTestId } = setup();
    const details = within(getByTestId("host-monitor-details"));

    expect(getByTestId("host-monitor-details").getAttribute("aria-label")).toBe("Host status");
    expect(details.getByText("linux · 8 logical CPUs")).toBeTruthy();
    expect(details.getByText("Live")).toBeTruthy();
    expect(queryByTestId("host-monitor-state")).toBeNull();

    const [cpu, memory] = getAllByTestId("host-monitor-history");
    expect(cpu!.getAttribute("aria-label")).toBe("CPU usage in the last three minutes");
    expect(memory!.getAttribute("aria-label")).toBe("Memory usage in the last three minutes");
    expect(details.getByText("Processor utilization")).toBeTruthy();
    expect(details.getByText("4 GiB / 16 GiB")).toBeTruthy();
    expect(details.getByText("Last 4 seconds")).toBeTruthy();
    expect(queryByText("Collecting samples…")).toBeNull();

    expect(details.getByText("0–2 KiB/s")).toBeTruthy();
    expect(details.getByText("Download").parentElement!.textContent).toBe("Download2 KiB/s");
    expect(details.getByText("Upload").parentElement!.textContent).toBe("Upload512 B/s");
    expect(getByLabelText("Download and upload rates over the same time window")).toBeTruthy();

    expect(details.getByText("System /")).toBeTruthy();
    expect(details.getByText("25 GiB free / 100 GiB")).toBeTruthy();
    expect(details.getByText("/data")).toBeTruthy();
    expect(details.getByText("0 B free / 0 B")).toBeTruthy();

    expect(getByTestId("host-monitor-footer").textContent).toMatch(
      /^Last sample · \d{2}:\d{2}:\d{2}Uptime · 2 hours$/,
    );
  });

  it("fills each disk bar by the used share and leaves an unsized disk empty", () => {
    const { getByText } = setup();
    const bar = (name: string) =>
      getByText(name).parentElement!.parentElement!.lastElementChild!
        .firstElementChild as HTMLElement;

    expect(bar("System /").style.width).toBe("75%");
    expect(bar("/data").style.width).toBe("0%");
  });

  it("names the macOS system volume and omits an unknown uptime", () => {
    const { getByText, getByTestId } = setup({
      snapshot: snapshot({ platform: "macos", uptimeSeconds: null }),
    });

    expect(getByText("APFS container")).toBeTruthy();
    expect(getByTestId("host-monitor-footer").textContent).not.toContain("Uptime");
  });

  it("says so when no disks are reported", () => {
    const { getByText } = setup({ snapshot: snapshot({ disks: [] }) });
    expect(getByText("Disk").parentElement!.parentElement!.textContent).toBe("DiskUnavailable");
  });

  it("shows that charts are still collecting when there is a single sample", () => {
    const only = sample(5_000, { rxBytesPerSecond: null, txBytesPerSecond: null });
    const { getAllByText, getByText } = setup({
      snapshot: snapshot({ current: only, history: [only] }),
    });

    expect(getAllByText("Collecting samples…")).toHaveLength(3);
    expect(getByText("Last 0 seconds")).toBeTruthy();
    expect(getByText("Download").parentElement!.textContent).toBe("Download—");
  });

  it("marks the host offline while keeping the last sample", () => {
    const { getByTestId, queryByText } = setup({ connected: false });

    expect(getByTestId("host-monitor-state").textContent).toBe("Host offline");
    expect(getByTestId("host-monitor-footer")).toBeTruthy();
    expect(queryByText("Retry")).toBeNull();
  });

  it.each([
    [{ restricted: true }, "This share does not grant access to host resource statistics."],
    [{ supported: false }, "Update this host to view resource statistics."],
    [{ snapshot: undefined }, "Reading host statistics…"],
  ] as const)("explains a paused monitor %#", (patch, message) => {
    const { getByTestId, getByText, queryByText } = setup({ ...patch });

    expect(getByTestId("host-monitor-state").textContent).toBe(message);
    expect(getByText("Paused")).toBeTruthy();
    expect(queryByText("Retry")).toBeNull();
  });

  it("prompts for a host until a snapshot arrives", () => {
    const { getByTestId, queryByTestId } = setup({ snapshot: undefined });
    expect(within(getByTestId("host-monitor-details")).getByText("Monitor host")).toBeTruthy();
    expect(queryByTestId("host-monitor-footer")).toBeNull();
  });

  it("offers a retry after a failed refresh and keeps showing the last sample", () => {
    const { getByTestId, getByText, props } = setup({ failed: true });

    expect(getByTestId("host-monitor-state").textContent).toBe(
      "Refresh failed. Showing the last sample.Retry",
    );
    expect(getByTestId("host-monitor-footer")).toBeTruthy();
    fireEvent.click(getByText("Retry"));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it("does not offer a retry that cannot succeed", () => {
    const { queryByText } = setup({ failed: true, supported: false });
    expect(queryByText("Retry")).toBeNull();
  });

  it("has no host picker for a single host", () => {
    const { queryByLabelText } = setup();
    expect(queryByLabelText("Monitor host")).toBeNull();
  });

  it("lets the user pin another host or go back to following the workspace", () => {
    const { getByLabelText, getByRole, getAllByRole, queryByRole, props } = setup({
      hosts: [desktop, laptop],
      picked: "b",
    });

    const picker = getByLabelText("Monitor host");
    expect(picker.textContent).toBe("Laptop");
    expect(queryByRole("listbox")).toBeNull();

    fireEvent.click(picker);
    expect(getByRole("listbox").getAttribute("aria-label")).toBe("Monitor host");
    expect(
      getAllByRole("option").map((option) => [
        option.textContent,
        option.getAttribute("aria-selected"),
      ]),
    ).toEqual([
      ["Follow current workspace", "false"],
      ["Desktop", "false"],
      ["Laptop", "true"],
    ]);

    fireEvent.click(getAllByRole("option")[1]!);
    expect(props.onSelect).toHaveBeenLastCalledWith("a");
    expect(queryByRole("listbox")).toBeNull();

    fireEvent.click(picker);
    fireEvent.click(getAllByRole("option")[0]!);
    expect(props.onSelect).toHaveBeenLastCalledWith(null);
  });

  it("shows that the monitor follows the workspace when no host is pinned", () => {
    const { getByLabelText, getAllByRole } = setup({ hosts: [desktop, laptop], picked: null });

    const picker = getByLabelText("Monitor host");
    expect(picker.textContent).toBe("Follow current workspace");
    fireEvent.click(picker);
    expect(getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
  });
});

describe("HostMonitorPanel", () => {
  function panel(patch: Partial<HostMonitorViewProps> = {}) {
    const props = {
      connected: true,
      supported: true,
      restricted: false,
      failed: false,
      snapshot: snapshot(),
      onRetry: vi.fn(),
      ...patch,
    };
    return { ...render(<HostMonitorPanel {...props} />), props };
  }

  it("shows the host's details inline, with no menu, header or host picker", () => {
    const { getByTestId, queryByTestId, queryByLabelText } = panel();
    const view = within(getByTestId("host-monitor-panel"));

    expect(queryByTestId("host-monitor-details")).toBeNull();
    expect(queryByLabelText("Close")).toBeNull();
    expect(queryByLabelText("Monitor host")).toBeNull();
    expect(view.getByText("linux · 8 logical CPUs")).toBeTruthy();
    expect(view.getByText("Live")).toBeTruthy();
    expect(view.getByText("4 GiB / 16 GiB")).toBeTruthy();
    expect(view.getByText("25 GiB free / 100 GiB")).toBeTruthy();
    expect(getByTestId("host-monitor-footer")).toBeTruthy();
  });

  it("says when the host is offline and offers a retry after a failed refresh", () => {
    const offline = panel({ connected: false });
    expect(offline.getByTestId("host-monitor-state").textContent).toBe("Host offline");
    cleanup();

    const { getByText, props } = panel({ failed: true });
    fireEvent.click(getByText("Retry"));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it("explains a host that cannot report yet", () => {
    const { getByTestId, queryByTestId } = panel({ supported: false, snapshot: undefined });
    expect(getByTestId("host-monitor-state").textContent).toBe(
      "Update this host to view resource statistics.",
    );
    expect(queryByTestId("host-monitor-footer")).toBeNull();
  });
});
