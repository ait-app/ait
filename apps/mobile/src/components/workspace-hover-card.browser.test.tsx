import React from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, Text, View } from "react-native";
import { PortalProvider } from "@gorhom/portal";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  clearResidentBrowserWebviewsForTests,
  presentBrowserWebview,
} from "@/desktop/browser/resident-webviews";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { WorkspaceHoverCard } from "./workspace-hover-card";

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHosts: () => [],
}));

// Stacking is read from the settled card, without the entering animation.
vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-reanimated")>()),
  FadeIn: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
}));

const SIDEBAR_WIDTH = 200;

const workspace: SidebarWorkspaceEntry = {
  workspaceKey: "host:workspace",
  serverId: "host",
  workspaceId: "workspace",
  projectViewKey: "project",
  projectName: "project",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "workspace",
  workspaceDirectory: "/project/workspace",
  workspaceDirectoryLabel: "~/project/workspace",
  title: null,
  currentBranch: "feature/card",
  statusBucket: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  prHint: null,
  archiveHasUncommittedChanges: null,
  archiveUnpushedCommitCount: null,
  scripts: [],
  hasRunningScripts: false,
};

// The app root as the shell builds it: one stacking context holding the tree and its portal host,
// which is where a card that is not sent to the overlay root would be drawn.
const appStyle = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
const sidebarStyle = { position: "absolute", top: 0, left: 0, width: SIDEBAR_WIDTH } as const;

let container: HTMLDivElement;
let root: Root;
let pane: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  // The browser pane the sidebar's card opens over.
  pane = document.createElement("div");
  pane.style.cssText = `position:fixed;top:0;bottom:0;right:0;left:${SIDEBAR_WIDTH}px`;
  document.body.append(container, pane);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  pane.remove();
  clearResidentBrowserWebviewsForTests();
  document.getElementById("overlay-root")?.remove();
  vi.unstubAllGlobals();
});

it("paints the card above a browser shown beside the sidebar", async () => {
  await page.viewport(900, 600);
  flushSync(() =>
    root.render(
      <View style={appStyle}>
        <PortalProvider>
          <View style={sidebarStyle}>
            <WorkspaceHoverCard workspace={workspace}>
              <Text testID="row">workspace</Text>
            </WorkspaceHoverCard>
          </View>
        </PortalProvider>
      </View>,
    ),
  );
  const webview = document.createElement("webview");
  presentBrowserWebview("browser", webview, pane, pane, { mode: "responsive" });

  const row = document.querySelector('[data-testid="row"]');
  row?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));

  const card = () => document.querySelector('[data-testid="workspace-hover-card"]');
  await expect.poll(() => card()?.getBoundingClientRect().left).toBeGreaterThan(SIDEBAR_WIDTH);
  const bounds = (card() as Element).getBoundingClientRect();
  const topmost = document.elementFromPoint(
    bounds.left + bounds.width / 2,
    bounds.top + bounds.height / 2,
  );
  expect(card()?.contains(topmost)).toBe(true);
});

it("keeps a press on the card away from whatever contains the row", async () => {
  await page.viewport(900, 600);
  const pressed = vi.fn();
  flushSync(() =>
    root.render(
      <PortalProvider>
        <Pressable onPress={pressed} style={sidebarStyle}>
          <WorkspaceHoverCard workspace={workspace}>
            <Text testID="row">workspace</Text>
          </WorkspaceHoverCard>
        </Pressable>
      </PortalProvider>,
    ),
  );
  document
    .querySelector('[data-testid="row"]')
    ?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));

  const title = () =>
    document.querySelector<HTMLElement>('[data-testid="hover-card-workspace-name"]');
  await expect.poll(() => title()?.getBoundingClientRect().left).toBeGreaterThan(SIDEBAR_WIDTH);
  title()?.click();

  expect(pressed).not.toHaveBeenCalled();
});
