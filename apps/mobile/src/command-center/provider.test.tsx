/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandCenterContribution } from "./contributions";
import {
  CommandCenterProvider,
  useCommandCenterActions,
  useCommandCenterContributions,
} from "./provider";

function action(id: string, rank = 0): CommandCenterContribution {
  return {
    id,
    group: "actions",
    groupRank: 0,
    rank,
    keywords: [],
    visibility: "always",
    run: () => undefined,
    presentation: { kind: "action", title: id },
  };
}

function Source(props: {
  sourceId: string;
  enabled?: boolean;
  actions: readonly CommandCenterContribution[];
}) {
  useCommandCenterActions({
    sourceId: props.sourceId,
    enabled: props.enabled ?? true,
    actions: props.actions,
  });
  return null;
}

function Listing({ onRender }: { onRender?: () => void }) {
  const snapshot = useCommandCenterContributions();
  onRender?.();
  return (
    <ul>
      {snapshot.contributions.map((contribution) => (
        <li key={contribution.id}>{contribution.id}</li>
      ))}
    </ul>
  );
}

function listed(view: ReturnType<typeof render>): string[] {
  return Array.from(view.container.querySelectorAll("li")).map((item) => item.textContent ?? "");
}

afterEach(() => cleanup());

describe("CommandCenterProvider", () => {
  it("publishes each source's actions under its source id, in rank then id order", () => {
    const root = [action("settings", 2), action("zeta", 1), action("alpha", 1)];
    const workspace = [action("new-agent", 0)];
    const view = render(
      <CommandCenterProvider>
        <Source sourceId="root" actions={root} />
        <Source sourceId="workspace" actions={workspace} />
        <Listing />
      </CommandCenterProvider>,
    );
    expect(listed(view)).toEqual([
      "workspace:new-agent",
      "root:alpha",
      "root:zeta",
      "root:settings",
    ]);
  });

  it("withdraws a source's actions when it is disabled and restores them when re-enabled", () => {
    const actions = [action("settings")];
    const tree = (enabled: boolean) => (
      <CommandCenterProvider>
        <Source sourceId="root" enabled={enabled} actions={actions} />
        <Listing />
      </CommandCenterProvider>
    );
    const view = render(tree(true));
    expect(listed(view)).toEqual(["root:settings"]);
    view.rerender(tree(false));
    expect(listed(view)).toEqual([]);
    view.rerender(tree(true));
    expect(listed(view)).toEqual(["root:settings"]);
  });

  it("withdraws a source's actions when the source unmounts", () => {
    const actions = [action("settings")];
    const tree = (mounted: boolean) => (
      <CommandCenterProvider>
        {mounted ? <Source sourceId="root" actions={actions} /> : null}
        <Listing />
      </CommandCenterProvider>
    );
    const view = render(tree(true));
    view.rerender(tree(false));
    expect(listed(view)).toEqual([]);
  });

  it("replaces a source's actions when the list changes", () => {
    const tree = (actions: CommandCenterContribution[]) => (
      <CommandCenterProvider>
        <Source sourceId="root" actions={actions} />
        <Listing />
      </CommandCenterProvider>
    );
    const view = render(tree([action("settings")]));
    view.rerender(tree([action("history"), action("home")]));
    expect(listed(view)).toEqual(["root:history", "root:home"]);
  });

  it("moves the actions when a source changes its id", () => {
    const actions = [action("settings")];
    const tree = (sourceId: string) => (
      <CommandCenterProvider>
        <Source sourceId={sourceId} actions={actions} />
        <Listing />
      </CommandCenterProvider>
    );
    const view = render(tree("agent:1"));
    view.rerender(tree("agent:2"));
    expect(listed(view)).toEqual(["agent:2:settings"]);
  });

  it("does not re-render listeners when a source re-registers the same list", () => {
    const actions = [action("settings")];
    const onRender = vi.fn();
    const tree = (label: string) => (
      <CommandCenterProvider>
        <span>{label}</span>
        <Source sourceId="root" actions={actions} />
        <Listing onRender={onRender} />
      </CommandCenterProvider>
    );
    const view = render(tree("first"));
    const rendersAfterMount = onRender.mock.calls.length;
    view.rerender(tree("second"));
    // The parent re-rendered Listing once; no extra pass came from the registry.
    expect(onRender.mock.calls.length).toBe(rendersAfterMount + 1);
  });

  it.each([
    ["reading contributions", () => <Listing />],
    ["registering actions", () => <Source sourceId="root" actions={[]} />],
  ])("refuses %s outside a provider", (_name, element) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(element())).toThrow("CommandCenterProvider is required");
    logged.mockRestore();
  });
});
