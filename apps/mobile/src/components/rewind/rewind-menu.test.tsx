// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AgentCapabilityFlags } from "@ait/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { RewindMenu } from "./rewind-menu";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <i data-testid="spinner" />,
}));

function capabilities(flags: Partial<AgentCapabilityFlags>): AgentCapabilityFlags {
  return flags as AgentCapabilityFlags;
}
const all = capabilities({
  supportsRewindConversation: true,
  supportsRewindFiles: true,
  supportsRewindBoth: true,
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

async function open() {
  fireEvent.click(screen.getByTestId("rewind-menu-trigger"));
  await screen.findByTestId("rewind-menu-content");
}

describe("RewindMenu", () => {
  it("is absent for an agent that cannot rewind anything", () => {
    const view = render(
      <RewindMenu capabilities={capabilities({})} rewoundText="" onRewind={vi.fn()} />,
    );
    expect(view.container.childElementCount).toBe(0);
  });

  it("offers only the kinds of rewind the agent supports, under a warning", async () => {
    render(
      <RewindMenu
        capabilities={capabilities({ supportsRewindConversation: true })}
        rewoundText="hello"
        onRewind={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Rewind to this message")).toBeTruthy();
    await open();
    expect(screen.getByTestId("rewind-menu-content").textContent).toContain(
      "This action cannot be undone",
    );
    expect(screen.getByTestId("rewind-menu-conversation").textContent).toContain(
      "Rewind conversation",
    );
    expect(screen.queryByTestId("rewind-menu-files")).toBeNull();
    expect(screen.queryByTestId("rewind-menu-both")).toBeNull();
  });

  it.each(["conversation", "files", "both"] as const)(
    "rewinds %s with the message text it was opened on",
    async (mode) => {
      const onRewind = vi.fn();
      render(<RewindMenu capabilities={all} rewoundText="the prompt" onRewind={onRewind} />);
      await open();
      await act(async () => {
        fireEvent.click(screen.getByTestId(`rewind-menu-${mode}`));
      });
      expect(onRewind).toHaveBeenCalledWith({ mode, rewoundText: "the prompt" });
    },
  );

  it("locks the trigger while a rewind is in flight and unlocks when it settles", async () => {
    let finish: () => void = () => {};
    const onRewind = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render(<RewindMenu capabilities={all} rewoundText="x" onRewind={onRewind} testID="rw" />);
    fireEvent.click(screen.getByTestId("rw-trigger"));
    await screen.findByTestId("rw-content");
    await act(async () => {
      fireEvent.click(screen.getByTestId("rewind-menu-files"));
    });

    const trigger = screen.getByTestId("rw-trigger");
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("spinner")).toBeTruthy();

    await act(async () => finish());
    expect(screen.getByTestId("rw-trigger").getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByTestId("spinner")).toBeNull();
    expect(onRewind).toHaveBeenCalledTimes(1);
  });

  it("unlocks again when the rewind fails", async () => {
    const onRewind = vi.fn(async () => {
      throw new Error("agent is busy");
    });
    render(<RewindMenu capabilities={all} rewoundText="x" onRewind={onRewind} />);
    await open();
    await act(async () => {
      fireEvent.click(screen.getByTestId("rewind-menu-both"));
    });
    expect(onRewind).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("rewind-menu-trigger").getAttribute("aria-disabled")).toBeNull();
  });

  it("stays locked while its owner reports a rewind under way", () => {
    render(<RewindMenu capabilities={all} rewoundText="x" onRewind={vi.fn()} isPending />);
    expect(screen.getByTestId("rewind-menu-trigger").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("spinner")).toBeTruthy();
    fireEvent.click(screen.getByTestId("rewind-menu-trigger"));
    expect(screen.queryByTestId("rewind-menu-content")).toBeNull();
  });
});
