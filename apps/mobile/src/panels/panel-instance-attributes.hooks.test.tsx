/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PaneProvider, type PaneContextValue } from "@/panels/pane-context";
import {
  getPanelInstanceAttributes,
  getWorkspacePanelAttributes,
  setPanelInstanceAttributes,
  useModifiedPanelTabIds,
  usePanelInstanceAttributes,
  usePublishPanelInstanceAttributes,
} from "./panel-instance-attributes";

const identity = { serverId: "host-a", workspaceId: "workspace-a", tabId: "tab-1" };

function wrapper({ children }: { children: ReactNode }) {
  return <PaneProvider value={identity as unknown as PaneContextValue}>{children}</PaneProvider>;
}

describe("usePublishPanelInstanceAttributes", () => {
  it("publishes a panel's unsaved state for its tab and withdraws it when the panel closes", () => {
    const suspendPendingSave = () => () => {};
    const hook = renderHook(
      (props: { modified: boolean }) =>
        usePublishPanelInstanceAttributes({ modified: props.modified, suspendPendingSave }),
      { wrapper, initialProps: { modified: true } },
    );

    expect(getPanelInstanceAttributes(identity)).toEqual({ modified: true, suspendPendingSave });
    expect(getWorkspacePanelAttributes("host-a:workspace-a", "tab-1").modified).toBe(true);
    expect(getWorkspacePanelAttributes("host-a:workspace-a", "tab-2").modified).toBe(false);

    hook.rerender({ modified: false });
    expect(getPanelInstanceAttributes(identity)).toEqual({ modified: false });

    hook.rerender({ modified: true });
    hook.unmount();
    expect(getPanelInstanceAttributes(identity)).toEqual({ modified: false });
  });
});

describe("usePanelInstanceAttributes", () => {
  it("follows the attributes published for its tab", () => {
    const { result, unmount } = renderHook(() => usePanelInstanceAttributes(identity));
    expect(result.current.modified).toBe(false);

    act(() => setPanelInstanceAttributes(identity, { modified: true }));
    expect(result.current.modified).toBe(true);

    act(() => setPanelInstanceAttributes({ ...identity, tabId: "tab-2" }, { modified: true }));
    act(() => setPanelInstanceAttributes(identity, { modified: false }));
    expect(result.current.modified).toBe(false);

    unmount();
    setPanelInstanceAttributes({ ...identity, tabId: "tab-2" }, { modified: false });
  });
});

describe("useModifiedPanelTabIds", () => {
  it("lists the workspace's tabs that have unsaved changes, as they change", () => {
    const tabIds = ["tab-1", "tab-2", "tab-3"];
    const { result, unmount } = renderHook(() =>
      useModifiedPanelTabIds({ serverId: "host-a", workspaceId: "workspace-a", tabIds }),
    );
    expect([...result.current]).toEqual([]);

    act(() => {
      setPanelInstanceAttributes({ ...identity, tabId: "tab-3" }, { modified: true });
      setPanelInstanceAttributes({ ...identity, tabId: "tab-1" }, { modified: true });
      setPanelInstanceAttributes({ ...identity, workspaceId: "workspace-b" }, { modified: true });
    });
    expect([...result.current]).toEqual(["tab-1", "tab-3"]);

    act(() => setPanelInstanceAttributes({ ...identity, tabId: "tab-3" }, { modified: false }));
    expect([...result.current]).toEqual(["tab-1"]);

    unmount();
    setPanelInstanceAttributes(identity, { modified: false });
    setPanelInstanceAttributes({ ...identity, workspaceId: "workspace-b" }, { modified: false });
  });
});
