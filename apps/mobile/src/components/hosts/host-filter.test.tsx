// @vitest-environment jsdom
import { createRef, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComboboxProps } from "@/components/ui/combobox";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import type { HostProfile } from "@/types/host-connection";
import { HostFilter } from "./host-filter";
import { ALL_HOSTS_OPTION_ID, HostPicker, type HostPickerProps } from "./host-picker";

const runtime = vi.hoisted(() => ({
  connections: {} as Record<string, { type: string; endpoint?: string }>,
}));

vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => "local" }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: (serverId: string) =>
    runtime.connections[serverId] ? { activeConnection: runtime.connections[serverId] } : null,
}));
vi.mock("@/components/host-status-dot", () => ({
  HostStatusDot: ({ serverId }: { serverId: string }) => <i data-testid={`dot-${serverId}`} />,
}));
// Keep the production picker model, option rows and callbacks; replace only the overlay surface.
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({ options, value, onSelect, renderOption, open, title, searchable }: ComboboxProps) =>
    open ? (
      <div data-testid="picker" data-title={title} data-searchable={String(searchable)}>
        {options.map((option) => (
          <div key={option.id}>
            {renderOption?.({
              option,
              selected: value === option.id,
              active: false,
              onPress: () => onSelect(option.id),
            })}
          </div>
        ))}
      </div>
    ) : null,
  ComboboxItem: (props: {
    label: string;
    description?: string;
    leadingSlot?: ReactNode;
    trailingSlot?: ReactNode;
    selected?: boolean;
    onPress: () => void;
    testID?: string;
  }) => (
    <div>
      {props.leadingSlot}
      <button
        aria-pressed={props.selected === true}
        data-description={props.description}
        data-testid={props.testID}
        onClick={props.onPress}
      >
        {props.label}
      </button>
      {props.trailingSlot}
    </div>
  ),
}));

function host(serverId: string, label: string): HostProfile {
  return {
    serverId,
    label,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [
      { id: `${serverId}-direct`, type: "directTcp", endpoint: `${serverId}.test:1234` },
    ],
    preferredConnectionId: `${serverId}-direct`,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
  };
}
const hosts = [host("server", "Build server"), host("local", "Laptop")];

function option(label: string): HTMLElement {
  return screen.getByRole("button", { name: label });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  runtime.connections = {};
});
afterEach(cleanup);

describe("HostFilter", () => {
  it("opens a picker with All hosts first, the local host next, and applies the choice", () => {
    const onSelectHost = vi.fn();
    render(
      <HostFilter
        hosts={hosts}
        selectedHost={ALL_HOSTS_OPTION_ID}
        onSelectHost={onSelectHost}
        triggerTestID="filter"
        hostOptionTestID={(serverId) => `filter-option-${serverId}`}
      />,
    );
    const trigger = screen.getByTestId("filter");
    expect(trigger.getAttribute("aria-label")).toBe("Filter: All hosts");
    expect(trigger.textContent).toBe("All hosts");
    expect(screen.queryByTestId("picker")).toBeNull();

    fireEvent.click(trigger);
    const picker = screen.getByTestId("picker");
    expect(picker.getAttribute("data-title")).toBe("Filter by host");
    expect(picker.getAttribute("data-searchable")).toBe("false");
    expect(Array.from(picker.querySelectorAll("button"), (button) => button.textContent)).toEqual([
      "All hosts",
      "Laptop",
      "Build server",
    ]);
    expect(option("All hosts").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("filter-option-server")).toBe(option("Build server"));
    expect(screen.getByTestId(`filter-option-${ALL_HOSTS_OPTION_ID}`)).toBe(option("All hosts"));

    fireEvent.click(option("Build server"));
    expect(onSelectHost).toHaveBeenCalledWith("server");
    expect(screen.queryByTestId("picker")).toBeNull();
  });

  it("shows the chosen host and its live status on the trigger", () => {
    render(
      <HostFilter
        hosts={hosts}
        selectedHost="server"
        onSelectHost={vi.fn()}
        triggerTestID="filter"
      />,
    );
    const trigger = screen.getByTestId("filter");
    expect(trigger.getAttribute("aria-label")).toBe("Filter: Build server");
    expect(trigger.querySelector('[data-testid="dot-server"]')).toBeTruthy();
    fireEvent.click(trigger);
    expect(option("Build server").getAttribute("aria-pressed")).toBe("true");
    expect(option("All hosts").getAttribute("aria-pressed")).toBe("false");
  });

  it("leaves All hosts out for a surface that acts on one host", () => {
    render(
      <HostFilter
        hosts={hosts}
        selectedHost="server"
        onSelectHost={vi.fn()}
        includeAllHost={false}
        triggerTestID="filter"
      />,
    );
    fireEvent.click(screen.getByTestId("filter"));
    expect(screen.queryByRole("button", { name: "All hosts" })).toBeNull();
    expect(option("Laptop")).toBeTruthy();
  });
});

describe("HostPicker options", () => {
  function mount(props: Partial<HostPickerProps> = {}) {
    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <HostPicker
        hosts={hosts}
        value="server"
        onSelect={onSelect}
        open
        onOpenChange={onOpenChange}
        anchorRef={createRef<View>()}
        {...props}
      >
        {null}
      </HostPicker>,
    );
    return { onSelect, onOpenChange };
  }

  it("describes how each host is reached when asked to", () => {
    const many = [
      host("socket", "Socket"),
      host("pipe", "Pipe"),
      host("relay", "Relay host"),
      host("tls", "TLS"),
      host("plain", "Plain"),
      host("lan", "LAN"),
      host("offline", "Offline"),
    ];
    runtime.connections = {
      socket: { type: "directSocket", endpoint: "/tmp/ait.sock" },
      pipe: { type: "directPipe", endpoint: "\\\\.\\pipe\\ait" },
      relay: { type: "accountRelay", endpoint: "relay.test:443" },
      tls: { type: "directTcp", endpoint: "server.example.com:443" },
      plain: { type: "directTcp", endpoint: "server.example.com:80" },
      lan: { type: "directTcp", endpoint: "127.0.0.1:6767" },
    };
    mount({ hosts: many, showActiveConnection: true });
    const description = (label: string) => option(label).getAttribute("data-description");
    expect(description("Socket")).toBe("Local");
    expect(description("Pipe")).toBe("Local");
    expect(description("Relay host")).toBe("Online relay");
    // Standard web ports say nothing; any other port is part of the address.
    expect(description("TLS")).toBe("server.example.com");
    expect(description("Plain")).toBe("server.example.com");
    expect(description("LAN")).toBe("127.0.0.1:6767");
    expect(description("Offline")).toBeNull();
  });

  it("keeps the connection to itself unless asked", () => {
    runtime.connections = { server: { type: "directTcp", endpoint: "server.test:1234" } };
    mount();
    expect(option("Build server").getAttribute("data-description")).toBeNull();
  });

  it("starts adding a host instead of selecting one", () => {
    const onAddHost = vi.fn();
    const { onSelect, onOpenChange } = mount({
      includeAddHost: true,
      onAddHost,
      addHostTestID: "add-host",
    });
    fireEvent.click(screen.getByTestId("add-host"));
    expect(screen.getByTestId("add-host").textContent).toBe("Add host");
    expect(onAddHost).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers to enable the built-in daemon instead of selecting a host", () => {
    const onEnableBuiltInDaemon = vi.fn();
    const { onSelect, onOpenChange } = mount({
      includeEnableBuiltInDaemon: true,
      onEnableBuiltInDaemon,
    });
    fireEvent.click(option("Enable built-in daemon"));
    expect(onEnableBuiltInDaemon).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("opens a host's settings from its row without selecting it", () => {
    const onOpenHostSettings = vi.fn();
    const { onSelect, onOpenChange } = mount({ onOpenHostSettings });
    fireEvent.click(screen.getByLabelText("Open Laptop settings"));
    expect(onOpenHostSettings).toHaveBeenCalledWith("local");
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("has no settings shortcut where the caller does not handle one", () => {
    mount();
    expect(screen.queryByLabelText("Open Laptop settings")).toBeNull();
  });

  it("becomes searchable only for a long list, and only when the caller allows it", () => {
    const many = Array.from({ length: 11 }, (_, index) => host(`h${index}`, `Host ${index}`));
    mount({ hosts: many, searchable: true });
    expect(screen.getByTestId("picker").getAttribute("data-searchable")).toBe("true");
    expect(screen.getByTestId("picker").getAttribute("data-title")).toBe("Host");
    cleanup();

    mount({ hosts: many.slice(0, 10), searchable: true });
    expect(screen.getByTestId("picker").getAttribute("data-searchable")).toBe("false");
    cleanup();

    mount({ hosts: many });
    expect(screen.getByTestId("picker").getAttribute("data-searchable")).toBe("false");
  });
});
