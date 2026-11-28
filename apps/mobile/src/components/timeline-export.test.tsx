/** @vitest-environment jsdom */
import "@/i18n/i18next";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineExport } from "./timeline-export";

interface Download {
  serverId: string;
  scopeId: string;
  status: string;
}

const fixture = vi.hoisted(() => ({
  supported: true,
  connectionStatus: "online",
  hasClient: true,
  downloads: new Map<string, Download>(),
  start: vi.fn(),
  client: { exportAgentTimeline: vi.fn(), cancelAgentTimelineExport: vi.fn() },
  hosts: [{ serverId: "other" }, { serverId: "host", label: "Build host" }],
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => fixture.hosts,
  useHostRuntimeSnapshot: () => ({
    connectionStatus: fixture.connectionStatus,
    activeConnectionId: "direct",
  }),
  getHostRuntimeStore: () => ({
    getClient: () => (fixture.hasClient ? fixture.client : null),
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(select: (state: unknown) => T) =>
    select({
      sessions: {
        host: { serverInfo: { features: { agentTimelineExport: fixture.supported } } },
      },
    }),
}));
vi.mock("@/stores/download-store", () => {
  const state = () => ({ downloads: fixture.downloads, startTimelineExport: fixture.start });
  return {
    useDownloadStore: Object.assign(
      <T,>(select: (value: ReturnType<typeof state>) => T) => select(state()),
      { getState: state },
    ),
  };
});

function radio(name: string): HTMLElement {
  return screen.getByRole("radio", { name });
}

// The selected choice is the one drawn on the raised surface.
function isSelected(element: HTMLElement | undefined): boolean {
  return element?.style.backgroundColor === "rgb(244, 244, 245)";
}

beforeEach(() => {
  fixture.supported = true;
  fixture.connectionStatus = "online";
  fixture.hasClient = true;
  fixture.downloads = new Map();
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("timeline export", () => {
  it("explains that export is unavailable on hosts without the feature or while offline", () => {
    fixture.supported = false;
    const view = render(<TimelineExport serverId="host" agentId="agent-1" />);
    expect(screen.queryByTestId("timeline-export-download")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    const unavailable = screen.getByTestId("timeline-export").lastElementChild?.textContent;
    expect(unavailable).toBeTruthy();

    fixture.supported = true;
    fixture.connectionStatus = "connecting";
    view.rerender(<TimelineExport serverId="host" agentId="agent-1" />);
    expect(screen.queryByTestId("timeline-export-download")).toBeNull();
    expect(screen.getByTestId("timeline-export").lastElementChild?.textContent).toBe(unavailable);
  });

  it("defaults to the conversation as Markdown", () => {
    render(<TimelineExport serverId="host" agentId="agent-1" />);
    const [conversation, timeline] = screen.getAllByRole("radio");
    expect(isSelected(conversation)).toBe(true);
    expect(isSelected(timeline)).toBe(false);
    expect(isSelected(radio("Markdown (.md)"))).toBe(true);
    expect(isSelected(radio("HTML (.html)"))).toBe(false);
  });

  it("starts a download for this agent that generates the chosen scope and format", () => {
    render(<TimelineExport serverId="host" agentId="agent-1" />);
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    fireEvent.click(radio("HTML (.html)"));
    expect(isSelected(radio("HTML (.html)"))).toBe(true);
    expect(isSelected(radio("Markdown (.md)"))).toBe(false);

    fireEvent.click(screen.getByTestId("timeline-export-download"));
    expect(fixture.start).toHaveBeenCalledTimes(1);
    const request = fixture.start.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      serverId: "host",
      agentId: "agent-1",
      daemonProfile: { serverId: "host", label: "Build host" },
      activeConnectionId: "direct",
    });

    // Nothing is generated until the download store asks for it.
    expect(fixture.client.exportAgentTimeline).not.toHaveBeenCalled();
    request.generate();
    expect(fixture.client.exportAgentTimeline).toHaveBeenCalledWith("agent-1", {
      format: "html",
      scope: "timeline",
    });
    request.release("token-1");
    expect(fixture.client.cancelAgentTimelineExport).toHaveBeenCalledWith("agent-1", "token-1");
  });

  it("does nothing when the host has no client", () => {
    fixture.hasClient = false;
    render(<TimelineExport serverId="host" agentId="agent-1" />);
    fireEvent.click(screen.getByTestId("timeline-export-download"));
    expect(fixture.start).not.toHaveBeenCalled();
  });

  it("locks the controls while this agent's export is downloading", () => {
    fixture.downloads.set("1", { serverId: "host", scopeId: "agent-1", status: "downloading" });
    render(<TimelineExport serverId="host" agentId="agent-1" />);
    const download = screen.getByTestId("timeline-export-download");
    expect(download.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(download);
    fireEvent.click(radio("HTML (.html)"));
    expect(fixture.start).not.toHaveBeenCalled();
    expect(isSelected(radio("HTML (.html)"))).toBe(false);
  });

  it("stays available while another agent's export or a finished one is listed", () => {
    fixture.downloads.set("1", { serverId: "host", scopeId: "agent-2", status: "downloading" });
    fixture.downloads.set("2", { serverId: "host", scopeId: "agent-1", status: "complete" });
    fixture.downloads.set("3", { serverId: "other", scopeId: "agent-1", status: "downloading" });
    render(<TimelineExport serverId="host" agentId="agent-1" />);
    fireEvent.click(screen.getByTestId("timeline-export-download"));
    expect(fixture.start).toHaveBeenCalledTimes(1);
  });
});
