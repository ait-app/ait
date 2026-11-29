/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { DownloadToast } from "@/components/download-toast";
import { useDownloadStore, type Download } from "@/stores/download-store";

function download(overrides: Partial<Download> = {}): Download {
  return {
    id: "dl-1",
    serverId: "host-1",
    scopeId: "agent-1",
    fileName: "session.md",
    status: "downloading",
    startedAt: 1,
    ...overrides,
  };
}

function show(...downloads: Download[]) {
  act(() => {
    useDownloadStore.setState({
      downloads: new Map(downloads.map((item) => [item.id, item])),
      activeDownloadId: downloads[0]?.id ?? null,
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  useDownloadStore.setState({ downloads: new Map(), activeDownloadId: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useDownloadStore.setState({ downloads: new Map(), activeDownloadId: null });
});

describe("download toast", () => {
  it("renders nothing without an active download", () => {
    const { container } = render(<DownloadToast />);
    expect(container.innerHTML).toBe("");
  });

  it("shows a starting download, then its progress, speed and time left", () => {
    const { container } = render(<DownloadToast />);
    show(download());
    expect(container.textContent).toBe("session.mdStarting...");

    show(download({ progress: { percent: 0.426, speed: 2048, eta: 75 } as Download["progress"] }));
    expect(container.textContent).toBe("session.md43% · 2.0 KB/s · 1m 15s");
    const fill = Array.from(container.querySelectorAll<HTMLElement>("div")).find(
      (node) => node.style.width === "43%",
    );
    expect(fill).toBeDefined();
  });

  it("lets a running download be cancelled and does not dismiss it by itself", () => {
    const cancel = vi.fn();
    render(<DownloadToast />);
    show(download({ cancel }));
    fireEvent.click(screen.getByLabelText("Cancel export"));
    expect(cancel).toHaveBeenCalledOnce();
    act(() => {
      vi.advanceTimersByTime(60_000); // virtual time
    });
    expect(useDownloadStore.getState().downloads.has("dl-1")).toBe(true);
  });

  it("offers no cancel for a download that cannot be cancelled", () => {
    render(<DownloadToast />);
    show(download());
    expect(screen.queryByLabelText("Cancel export")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    [{ status: "complete" }, "Download complete"],
    [
      { status: "browser_handoff" },
      "Sent to browser — check your browser’s downloads to finish saving.",
    ],
    [{ status: "error" }, "Download failed"],
    [{ status: "error", message: "Disk is full" }, "Disk is full"],
  ] as Array<[Partial<Download>, string]>)(
    "reports %o and dismisses itself after three seconds",
    (state, text) => {
      const { container } = render(<DownloadToast />);
      show(download(state));
      expect(container.textContent).toBe(`session.md${text}`);
      act(() => {
        vi.advanceTimersByTime(2999); // virtual time
      });
      expect(useDownloadStore.getState().downloads.has("dl-1")).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1); // virtual time
      });
      expect(useDownloadStore.getState().downloads.has("dl-1")).toBe(false);
      expect(container.innerHTML).toBe("");
    },
  );

  it("can be dismissed at once, revealing the next most recent download", () => {
    const { container } = render(<DownloadToast />);
    show(
      download({ status: "complete" }),
      download({ id: "dl-0", fileName: "older.md", startedAt: 0 }),
    );
    // The dismiss control carries no role or label; it is the toast's only focusable element.
    const dismiss = container.querySelector<HTMLElement>('[tabindex="0"]');
    expect(dismiss).not.toBeNull();
    fireEvent.click(dismiss as HTMLElement);
    expect(useDownloadStore.getState().downloads.has("dl-1")).toBe(false);
    expect(container.textContent).toBe("older.mdStarting...");
  });

  it("restarts the dismissal countdown when the download changes state", () => {
    render(<DownloadToast />);
    show(download({ status: "error", message: "Retrying" }));
    act(() => {
      vi.advanceTimersByTime(2000); // virtual time
    });
    show(download({ status: "complete" }));
    act(() => {
      vi.advanceTimersByTime(2000); // virtual time
    });
    expect(useDownloadStore.getState().downloads.has("dl-1")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    expect(useDownloadStore.getState().downloads.has("dl-1")).toBe(false);
  });
});
