/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import type { AgentQueuedInput } from "@ait/protocol/agent-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostQueueDock, type HostQueueDockLabels } from "./host-queue-dock";

const { theme } = vi.hoisted(() => ({
  theme: {
    spacing: { 0.5: 2, 1: 4, 1.5: 6, 2: 8, 3: 12 },
    borderWidth: { 1: 1 },
    borderRadius: { md: 6, lg: 8, full: 999 },
    fontSize: { sm: 13, base: 14 },
    colors: {
      foreground: "#111",
      foregroundMuted: "#666",
      surface1: "#f7f7f7",
      surface2: "#ececec",
      border: "#ddd",
      accent: "#20744A",
      accentForeground: "#fff",
      statusWarning: "#7b5d39",
    },
  },
}));

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
  withUnistyles:
    (Component: React.ComponentType<Record<string, unknown>>) =>
    ({
      uniProps,
      ...rest
    }: {
      uniProps?: (theme: unknown) => Record<string, unknown>;
    } & Record<string, unknown>) => {
      const themed = uniProps ? uniProps(theme) : {};
      return React.createElement(Component, { ...rest, ...themed });
    },
}));

const LABELS: HostQueueDockLabels = {
  queuedCount: (count) => `${count} queued`,
  startRetryStatus: (attempt, maxAttempts) =>
    `Session failed to start, retrying (${attempt}/${maxAttempts})`,
  showAll: "Show all",
  hideExtra: "Hide extra",
  edit: "Edit",
  saveEdit: "Save",
  cancelEdit: "Cancel",
  steer: "Send now",
  remove: "Remove",
  attachmentCount: (count) => `${count} attachment(s)`,
};

function renderDock(props: Partial<React.ComponentProps<typeof HostQueueDock>>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const item: AgentQueuedInput = {
    messageId: "m-1",
    text: "pending",
    imageCount: 0,
    attachmentCount: 0,
    createdAt: null,
  };
  act(() => {
    root.render(
      <HostQueueDock
        items={[item]}
        canSteer={false}
        onEdit={async () => true}
        onSteer={async () => undefined}
        onRemove={async () => undefined}
        labels={LABELS}
        {...props}
      />,
    );
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("HostQueueDock", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows session-start retry status for a single retrying item and hides steer when idle", () => {
    const view = renderDock({
      showSteer: false,
      canSteer: false,
      items: [
        {
          messageId: "m-1",
          text: "hello",
          imageCount: 0,
          attachmentCount: 0,
          createdAt: null,
          startRetry: { attempt: 2, maxAttempts: 5 },
        },
      ],
    });

    expect(
      view.container.querySelector('[data-testid="host-queue-retry-status"]')?.textContent,
    ).toBe("Session failed to start, retrying (2/5)");
    expect(view.container.querySelector('[data-testid="host-queue-steer-m-1"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="host-queue-edit-m-1"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="host-queue-remove-m-1"]')).not.toBeNull();
    view.unmount();
  });

  it("shows the steer button while an agent turn is active", () => {
    const view = renderDock({
      showSteer: true,
      canSteer: true,
    });

    expect(view.container.querySelector('[data-testid="host-queue-retry-status"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="host-queue-steer-m-1"]')).not.toBeNull();
    view.unmount();
  });
});
