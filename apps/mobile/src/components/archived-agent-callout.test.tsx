/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { ArchivedAgentCallout } from "@/components/archived-agent-callout";

const mocks = vi.hoisted(() => ({
  client: null as null | { refreshAgent: ReturnType<typeof vi.fn> },
  connected: true,
  clientFor: "",
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => {
    mocks.clientFor = serverId;
    return mocks.client;
  },
  useHostRuntimeIsConnected: () => mocks.connected,
}));
vi.mock("@/keyboard/shift", () => ({
  KeyboardTranslateView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function unarchiveButton(): HTMLElement {
  return screen.getByRole("button", { name: "Unarchive" });
}

function isDisabled(): boolean {
  return unarchiveButton().getAttribute("aria-disabled") === "true";
}

beforeEach(() => {
  mocks.client = { refreshAgent: vi.fn().mockResolvedValue(undefined) };
  mocks.connected = true;
});

afterEach(cleanup);

describe("archived agent callout", () => {
  it("unarchives the agent on its host and stays busy until the agent comes back", async () => {
    render(<ArchivedAgentCallout serverId="host-1" agentId="agent-7" />);
    expect(screen.getByText("This agent is archived")).toBeTruthy();
    expect(mocks.clientFor).toBe("host-1");
    expect(isDisabled()).toBe(false);
    fireEvent.click(unarchiveButton());
    await waitFor(() => expect(isDisabled()).toBe(true));
    expect(mocks.client?.refreshAgent).toHaveBeenCalledWith("agent-7");
    await act(async () => {});
    // Success replaces this callout with the live composer; until then it must not fire twice.
    fireEvent.click(unarchiveButton());
    expect(mocks.client?.refreshAgent).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("agent-unarchive-error")).toBeNull();
  });

  it("shows why unarchiving failed and allows another attempt", async () => {
    mocks.client?.refreshAgent.mockRejectedValueOnce(new Error("agent storage is locked"));
    render(<ArchivedAgentCallout serverId="host-1" agentId="agent-7" />);
    fireEvent.click(unarchiveButton());
    await waitFor(() =>
      expect(screen.getByTestId("agent-unarchive-error").textContent).toBe(
        "agent storage is locked",
      ),
    );
    expect(isDisabled()).toBe(false);
    fireEvent.click(unarchiveButton());
    await waitFor(() => expect(mocks.client?.refreshAgent).toHaveBeenCalledTimes(2));
    // The earlier error is cleared as soon as the retry starts.
    expect(screen.queryByTestId("agent-unarchive-error")).toBeNull();
  });

  it("cannot unarchive while the host is disconnected", () => {
    mocks.connected = false;
    render(<ArchivedAgentCallout serverId="host-1" agentId="agent-7" />);
    expect(isDisabled()).toBe(true);
    fireEvent.click(unarchiveButton());
    expect(mocks.client?.refreshAgent).not.toHaveBeenCalled();
  });

  it("does nothing while the host has no client yet", async () => {
    mocks.client = null;
    render(<ArchivedAgentCallout serverId="host-1" agentId="agent-7" />);
    fireEvent.click(unarchiveButton());
    await act(async () => {});
    expect(isDisabled()).toBe(false);
    expect(screen.queryByTestId("agent-unarchive-error")).toBeNull();
  });
});
