// @vitest-environment jsdom
import React from "react";
import { cleanup, configure, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentRouteResolutionView } from "./agent-route-resolution-view";

configure({ defaultHidden: true });

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));

type Resolution = React.ComponentProps<typeof AgentRouteResolutionView>["resolution"];

function setup(resolution: Resolution, lastHostError: string | null = null) {
  const actions = { onRetry: vi.fn(), onManageHost: vi.fn(), onBack: vi.fn() };
  const view = render(
    <AgentRouteResolutionView
      resolution={resolution}
      hostName="Studio Mac"
      lastHostError={lastHostError}
      {...actions}
    />,
  );
  return { ...view, ...actions };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

describe("AgentRouteResolutionView", () => {
  it("shows progress without actions while the agent is being fetched", () => {
    const { getByTestId, queryByRole } = setup({ kind: "fetchingAgent" });

    expect(getByTestId("agent-route-fetching").textContent).toBe(
      "Preparing Studio Mac session...We will show this agent in a moment.",
    );
    expect(getByTestId("loading-spinner")).toBeTruthy();
    expect(queryByRole("button")).toBeNull();
  });

  it("reports a failed lookup with retry and back", () => {
    const { getByTestId, getByText, queryByText, onRetry, onBack, onManageHost } = setup({
      kind: "lookupError",
      error: "Agent a1 was not found",
    });

    expect(getByTestId("agent-route-lookup-error").textContent).toContain("Failed to load agent");
    expect(getByText("Agent a1 was not found")).toBeTruthy();
    expect(queryByText("Manage host")).toBeNull();

    fireEvent.click(getByText("Retry"));
    fireEvent.click(getByText("Back"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onManageHost).not.toHaveBeenCalled();
  });

  it.each(["connecting", "idle"] as const)(
    "waits quietly while the host is %s",
    (connectionStatus) => {
      const { getByTestId, queryByRole } = setup(
        { kind: "waitingForHost", connectionStatus },
        "previous attempt timed out",
      );

      expect(getByTestId("agent-route-waiting-for-host").textContent).toBe(
        "Connecting to Studio Mac...We will show this agent once the host is online." +
          "previous attempt timed out",
      );
      expect(getByTestId("loading-spinner")).toBeTruthy();
      expect(queryByRole("button")).toBeNull();
    },
  );

  it("says the host is offline and offers to retry or manage it", () => {
    const { getByTestId, getByText, queryByTestId, onRetry, onManageHost, onBack } = setup({
      kind: "waitingForHost",
      connectionStatus: "offline",
    });

    expect(getByTestId("agent-route-waiting-for-host").textContent).toContain(
      "Studio Mac is offlineHost status: Offline",
    );
    expect(queryByTestId("loading-spinner")).toBeNull();

    fireEvent.click(getByText("Retry"));
    fireEvent.click(getByText("Manage host"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onManageHost).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("shows the host's last error when it cannot be reached", () => {
    const { getByTestId, getByText } = setup(
      { kind: "waitingForHost", connectionStatus: "error" },
      "TLS handshake failed",
    );

    expect(getByTestId("agent-route-waiting-for-host").textContent).toContain(
      "Cannot reach Studio MacHost status: ErrorTLS handshake failed",
    );
    expect(getByText("Manage host")).toBeTruthy();
  });
});
