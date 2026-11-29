// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCurrentOverlayLayer } from "@/lib/overlay-root";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { ProviderSettingsHost } from "./provider-settings-host";

const sheet = vi.hoisted(() => ({ mounts: 0 }));

vi.mock("@/components/provider-diagnostic-sheet", () => ({
  ProviderDiagnosticSheet: (props: {
    provider: string;
    serverId: string;
    cwd?: string;
    visible: boolean;
    onClose: () => void;
  }) => {
    const layer = useCurrentOverlayLayer();
    React.useEffect(() => {
      sheet.mounts += 1;
    }, []);
    return (
      <div
        data-testid="provider-sheet"
        data-provider={props.provider}
        data-server-id={props.serverId}
        data-cwd={props.cwd ?? ""}
        data-visible={String(props.visible)}
        data-layer={layer}
      >
        <button type="button" onClick={props.onClose}>
          Close provider sheet
        </button>
      </div>
    );
  },
}));

const open = (
  target: Parameters<ReturnType<typeof useProviderSettingsStore.getState>["open"]>[0],
) => act(() => useProviderSettingsStore.getState().open(target));

beforeEach(() => {
  vi.stubGlobal("React", React);
  sheet.mounts = 0;
  useProviderSettingsStore.setState({
    serverId: null,
    provider: null,
    cwd: undefined,
    overlayParentLayer: 0,
    visible: false,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProviderSettingsHost", () => {
  it("renders nothing until some surface asks for a provider's settings", () => {
    const view = render(<ProviderSettingsHost />);
    expect(view.container.textContent).toBe("");
  });

  it("opens the sheet for the requested provider above the layer that asked for it", () => {
    render(<ProviderSettingsHost />);
    const baseLayer = (() => {
      open({ serverId: "server-1", provider: "codex" });
      return Number(screen.getByTestId("provider-sheet").getAttribute("data-layer"));
    })();
    open({ serverId: "server-1", provider: "codex", cwd: "/repo", overlayParentLayer: 3 });

    const node = screen.getByTestId("provider-sheet");
    expect(node.getAttribute("data-provider")).toBe("codex");
    expect(node.getAttribute("data-server-id")).toBe("server-1");
    expect(node.getAttribute("data-cwd")).toBe("/repo");
    expect(node.getAttribute("data-visible")).toBe("true");
    expect(Number(node.getAttribute("data-layer"))).toBe(baseLayer + 3);
  });

  it("keeps the sheet mounted but hidden after it is closed", () => {
    render(<ProviderSettingsHost />);
    open({ serverId: "server-1", provider: "codex" });
    fireEvent.click(screen.getByText("Close provider sheet"));
    expect(screen.getByTestId("provider-sheet").getAttribute("data-visible")).toBe("false");
    expect(useProviderSettingsStore.getState().visible).toBe(false);
  });

  it("starts a fresh sheet when the target changes, and reuses it for the same target", () => {
    render(<ProviderSettingsHost />);
    open({ serverId: "server-1", provider: "codex", cwd: "/repo" });
    open({ serverId: "server-1", provider: "codex", cwd: "/repo" });
    expect(sheet.mounts).toBe(1);

    open({ serverId: "server-1", provider: "codex", cwd: "/other" });
    expect(sheet.mounts).toBe(2);
    open({ serverId: "server-2", provider: "codex", cwd: "/other" });
    expect(sheet.mounts).toBe(3);
    open({ serverId: "server-2", provider: "claude", cwd: "/other" });
    expect(sheet.mounts).toBe(4);
  });
});
