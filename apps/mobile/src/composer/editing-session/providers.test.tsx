/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ComposerEditingScope,
  ComposerEditingSessionsProvider,
  WorkspaceComposerEditingSessionsProvider,
  useComposerEditingSession,
  useComposerFullscreen,
  useComposerTabFullscreen,
  type ComposerEditingSession,
} from "./index";

afterEach(cleanup);

interface Probe {
  chat: ComposerEditingSession | null;
  terminal: ComposerEditingSession | null;
  tabFullscreen: boolean | null;
  chatFullscreen: boolean | null;
}

function Editor({ probe }: { probe: Probe }) {
  probe.chat = useComposerEditingSession("chat");
  probe.terminal = useComposerEditingSession("terminal");
  probe.chatFullscreen = useComposerFullscreen(probe.chat);
  return null;
}

function Chrome({ probe, tabId }: { probe: Probe; tabId: string | null }) {
  probe.tabFullscreen = useComposerTabFullscreen("workspace", tabId);
  return null;
}

function createProbe(): Probe {
  return { chat: null, terminal: null, tabFullscreen: null, chatFullscreen: null };
}

function Workspace({
  tabIds,
  mounted,
  probe,
  targetKey = "agent-1",
}: {
  tabIds: readonly string[];
  mounted: boolean;
  probe: Probe;
  targetKey?: string;
}) {
  return (
    <WorkspaceComposerEditingSessionsProvider workspaceKey="workspace" tabIds={tabIds}>
      <Chrome probe={probe} tabId="tab-1" />
      {mounted ? (
        <ComposerEditingScope tabId="tab-1" targetKey={targetKey}>
          <Editor probe={probe} />
        </ComposerEditingScope>
      ) : null}
    </WorkspaceComposerEditingSessionsProvider>
  );
}

function wrapper({ children }: { children: ReactNode }) {
  return <ComposerEditingSessionsProvider>{children}</ComposerEditingSessionsProvider>;
}

describe("composer editing sessions", () => {
  it("keeps a tab's session across a remount of its editor, one per purpose", () => {
    const probe = createProbe();
    const tabs = ["tab-1"];
    const view = render(<Workspace tabIds={tabs} mounted probe={probe} />, { wrapper });
    const chat = probe.chat;
    expect(chat).not.toBeNull();
    expect(probe.terminal).not.toBe(chat);

    view.rerender(<Workspace tabIds={tabs} mounted={false} probe={probe} />);
    probe.chat = null;
    view.rerender(<Workspace tabIds={tabs} mounted probe={probe} />);

    expect(probe.chat).toBe(chat);
  });

  it("starts a fresh session when the tab shows a different target", () => {
    const probe = createProbe();
    const tabs = ["tab-1"];
    const view = render(<Workspace tabIds={tabs} mounted probe={probe} />, { wrapper });
    const first = probe.chat;

    view.rerender(<Workspace tabIds={tabs} mounted probe={probe} targetKey="agent-2" />);

    expect(probe.chat).not.toBe(first);
  });

  it("tells the tab's chrome when any of its composers is fullscreen", () => {
    const probe = createProbe();
    render(<Workspace tabIds={["tab-1"]} mounted probe={probe} />, { wrapper });
    expect(probe.tabFullscreen).toBe(false);

    act(() => probe.terminal?.setFullscreen(true));
    expect(probe.tabFullscreen).toBe(true);
    expect(probe.chatFullscreen).toBe(false);

    act(() => probe.terminal?.setFullscreen(false));
    expect(probe.tabFullscreen).toBe(false);
  });

  it("forgets the sessions of tabs the workspace closed", () => {
    const probe = createProbe();
    const view = render(<Workspace tabIds={["tab-1"]} mounted probe={probe} />, { wrapper });
    const chat = probe.chat;
    act(() => chat?.setFullscreen(true));
    expect(probe.tabFullscreen).toBe(true);

    view.rerender(<Workspace tabIds={["tab-2"]} mounted={false} probe={probe} />);
    expect(probe.tabFullscreen).toBe(false);

    view.rerender(<Workspace tabIds={["tab-1"]} mounted probe={probe} />);
    expect(probe.chat).not.toBe(chat);
    expect(probe.chatFullscreen).toBe(false);
  });

  it("reports no fullscreen tab without a tab or outside the app's session owner", () => {
    const noTab = renderHook(() => useComposerTabFullscreen("workspace", null), { wrapper });
    expect(noTab.result.current).toBe(false);

    const outside = renderHook(() => useComposerTabFullscreen("workspace", "tab-1"));
    expect(outside.result.current).toBe(false);
  });

  it("falls back to a session local to the editor outside any workspace scope", () => {
    const { result, rerender } = renderHook(() => useComposerEditingSession("chat"));
    const local = result.current;

    rerender();

    expect(result.current).toBe(local);
    act(() => local.setFullscreen(true));
    expect(local.getFullscreen()).toBe(true);
  });
});
