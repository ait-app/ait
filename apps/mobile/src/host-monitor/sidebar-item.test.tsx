// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostMonitorSidebar } from "./sidebar-item";
import type { HostMonitorViewProps } from "./view";

interface Stats {
  connected: boolean;
  supported: boolean;
  restricted: boolean;
  isError: boolean;
  data?: { current: { at: number } };
  refetch: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
  selection: {
    current: {} as {
      host: { serverId: string; label: string } | null;
      hosts: { serverId: string; label: string }[];
      picked: string | null;
      select: (serverId: string | null) => void;
    },
  },
  summary: { current: {} as Stats },
  detail: { current: {} as Stats },
  polls: [] as [string, boolean, boolean][],
  view: { current: null as HostMonitorViewProps | null },
}));

vi.mock("./queries", () => ({
  useMonitorSelection: () => h.selection.current,
  useHostStats: (serverId: string, includeHistory: boolean, active: boolean) => {
    h.polls.push([serverId, includeHistory, active]);
    return includeHistory ? h.detail.current : h.summary.current;
  },
}));
vi.mock("./view", () => ({
  HostMonitorView: (props: HostMonitorViewProps) => {
    h.view.current = props;
    return (
      <div data-testid="monitor" data-open={props.open}>
        <button type="button" onClick={() => props.onOpenChange(!props.open)}>
          toggle
        </button>
        <button type="button" onClick={props.onRetry}>
          retry
        </button>
      </div>
    );
  },
}));

const desktop = { serverId: "a", label: "Desktop" };

function stats(patch: Partial<Stats> = {}): Stats {
  return {
    connected: true,
    supported: true,
    restricted: false,
    isError: false,
    refetch: vi.fn(async () => ({})),
    ...patch,
  };
}

/** The polling arguments of the most recent render: [summary, detail]. */
const lastPolls = () => h.polls.slice(-2);

beforeEach(() => {
  h.selection.current = { host: desktop, hosts: [desktop], picked: null, select: vi.fn() };
  h.summary.current = stats({ data: { current: { at: 10 } } });
  h.detail.current = stats();
  h.polls.length = 0;
  h.view.current = null;
});

afterEach(cleanup);

describe("HostMonitorSidebar", () => {
  it("renders nothing without a host to monitor", () => {
    h.selection.current = { host: null, hosts: [], picked: null, select: vi.fn() };
    const { container } = render(<HostMonitorSidebar active />);

    expect(container.childElementCount).toBe(0);
    expect(lastPolls()).toEqual([
      ["", false, true],
      ["", true, false],
    ]);
  });

  it("polls only the summary while the details are closed", () => {
    render(<HostMonitorSidebar active />);

    expect(lastPolls()).toEqual([
      ["a", false, true],
      ["a", true, false],
    ]);
    expect(h.view.current).toMatchObject({
      host: desktop,
      hosts: [desktop],
      picked: null,
      onSelect: h.selection.current.select,
      open: false,
      connected: true,
      supported: true,
      restricted: false,
      failed: false,
      snapshot: { current: { at: 10 } },
    });
  });

  it("switches polling to the detailed history while the details are open", () => {
    h.detail.current = stats({ isError: true, connected: false });
    const { getByText } = render(<HostMonitorSidebar active />);

    fireEvent.click(getByText("toggle"));
    expect(lastPolls()).toEqual([
      ["a", false, false],
      ["a", true, true],
    ]);
    // The open view reports the detail query's health, not the summary's.
    expect(h.view.current).toMatchObject({ open: true, failed: true, connected: false });

    fireEvent.click(getByText("retry"));
    expect(h.detail.current.refetch).toHaveBeenCalledTimes(1);
    expect(h.summary.current.refetch).not.toHaveBeenCalled();
  });

  it("retries the summary query while closed", () => {
    const { getByText } = render(<HostMonitorSidebar active />);
    fireEvent.click(getByText("retry"));
    expect(h.summary.current.refetch).toHaveBeenCalledTimes(1);
  });

  it("stops polling and closes the details while the sidebar is inactive", () => {
    const view = render(<HostMonitorSidebar active />);
    fireEvent.click(view.getByText("toggle"));
    view.rerender(<HostMonitorSidebar active={false} />);

    expect(lastPolls()).toEqual([
      ["a", false, false],
      ["a", true, false],
    ]);
    expect(h.view.current!.open).toBe(false);
  });

  it("shows whichever of the two samples is newer", () => {
    h.detail.current = stats({ data: { current: { at: 25 } } });
    render(<HostMonitorSidebar active />);
    expect(h.view.current!.snapshot).toEqual({ current: { at: 25 } });
  });

  it("withholds samples from a share that may not see host statistics", () => {
    h.summary.current = stats({ restricted: true, data: { current: { at: 10 } } });
    render(<HostMonitorSidebar active />);

    expect(h.view.current!.restricted).toBe(true);
    expect(h.view.current!.snapshot).toBeUndefined();
  });
});
