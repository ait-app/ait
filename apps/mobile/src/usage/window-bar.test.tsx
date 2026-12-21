/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { UsageBalanceBar } from "./balance-bar";
import type { UsageBalance, UsageWindow } from "./types";
import { UsageWindowBar } from "./window-bar";

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));

const NOW = Date.parse("2026-10-10T12:00:00Z");
// The fixture theme's tone colours, as jsdom reports them.
const TONE = {
  default: "rgb(102, 102, 102)",
  ok: "rgb(21, 128, 61)",
  warning: "rgb(217, 119, 6)",
  danger: "rgb(185, 28, 28)",
};
const onTogglePin = vi.fn();

function renderWindow(
  window: UsageWindow,
  props: Partial<React.ComponentProps<typeof UsageWindowBar>> = {},
) {
  return render(
    <UsageWindowBar
      window={window}
      displayAs="used"
      pinnable
      pinned={false}
      onTogglePin={onTogglePin}
      pinLabel="Pin Claude Session"
      pinTestID="pin"
      {...props}
    />,
  );
}

/** The meter's fill: sized as a percent of its track and coloured by the tone. */
function meterFill(container: HTMLElement): HTMLElement | null {
  return (
    [...container.querySelectorAll<HTMLElement>("div")].find(
      (node) => node.style.width.endsWith("%") && node.style.height === "100%",
    ) ?? null
  );
}

/** The row's background layer, which is the first thing in a row. */
function highlight(row: HTMLElement): HTMLElement {
  return row.firstElementChild as HTMLElement;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("UsageWindowBar", () => {
  it("says when the window resets and includes it in the row's accessible label", () => {
    renderWindow({
      id: "primary",
      label: "Session",
      shortLabel: "5h",
      usedPct: 31,
      resetsAt: "2026-10-10T14:00:00Z",
    });

    const row = screen.getByTestId("pin");
    expect(row.textContent).toContain("Session31%");
    expect(row.textContent).toContain("resets 2h");
    expect(row.getAttribute("aria-label")).toBe("Pin Claude Session, 31% · resets 2h");
  });

  it("warns when the window runs out before it resets", () => {
    renderWindow({
      id: "primary",
      label: "Session",
      usedPct: 80,
      resetsAt: "2026-10-10T16:00:00Z",
      runsOutAt: "2026-10-10T12:30:00Z",
      shortfallPct: 12,
    });

    const row = screen.getByTestId("pin");
    expect(row.textContent).toContain("runs out 30m");
    expect(row.textContent).not.toContain("resets");
    expect(screen.getByText("runs out 30m").style.color).toBe(TONE.danger);
  });

  it("does not warn from a retained report whose run-out time has passed", () => {
    renderWindow(
      {
        id: "primary",
        label: "Session",
        usedPct: 80,
        resetsAt: "2026-10-10T11:00:00Z",
        runsOutAt: "2026-10-10T10:00:00Z",
        shortfallPct: 12,
      },
      { retained: true },
    );

    const row = screen.getByTestId("pin");
    expect(row.textContent).not.toContain("runs out");
    expect(row.textContent).toContain("Reset time passed");
  });

  it("shows a dash and an empty meter for a window without a percent", () => {
    const { container } = renderWindow({ id: "primary", label: "Session" });

    expect(screen.getByTestId("pin").textContent).toBe("Session—");
    expect(meterFill(container)?.style.width).toBe("0%");
    expect(screen.getByTestId("pin").getAttribute("aria-label")).toBe("Pin Claude Session, —");
  });

  it("colours the meter by how much is used unless the source names a tone", () => {
    const tone = (window: Partial<UsageWindow>) => {
      const { container } = renderWindow({ id: "w", label: "W", ...window });
      const colour = meterFill(container)?.style.backgroundColor;
      cleanup();
      return colour;
    };

    expect(tone({ usedPct: 50 })).toBe(TONE.default);
    expect(tone({ usedPct: 70 })).toBe(TONE.warning);
    expect(tone({ usedPct: 91 })).toBe(TONE.danger);
    expect(tone({ usedPct: 95, tone: "ok" })).toBe(TONE.ok);
    expect(tone({ usedPct: 5, tone: "danger" })).toBe(TONE.danger);
  });

  it("clamps an over-quota window's meter to the full track", () => {
    const { container } = renderWindow({ id: "primary", label: "Session", usedPct: 140 });

    expect(meterFill(container)?.style.width).toBe("100%");
  });

  it("toggles the pin when the row is pressed", () => {
    renderWindow({ id: "primary", label: "Session", usedPct: 31 });

    fireEvent.click(screen.getByTestId("pin"));

    expect(onTogglePin).toHaveBeenCalledOnce();
  });

  it("previews the pinned surface at half strength while an unpinned row is hovered", () => {
    renderWindow({ id: "primary", label: "Session", usedPct: 31 });
    const row = screen.getByTestId("pin");
    expect(highlight(row).style.display).toBe("none");

    act(() => {
      row.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    });
    expect(highlight(row).style.display).not.toBe("none");
    expect(highlight(row).style.opacity).toBe("0.5");

    act(() => {
      row.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    });
    expect(highlight(row).style.display).toBe("none");
  });

  it("keeps a pinned row's surface at full strength, hovered or not", () => {
    renderWindow({ id: "primary", label: "Session", usedPct: 31 }, { pinned: true });
    const row = screen.getByTestId("pin");
    expect(highlight(row).style.display).not.toBe("none");
    expect(highlight(row).style.opacity).toBe("");

    act(() => {
      row.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    });
    expect(highlight(row).style.opacity).toBe("");
  });
});

describe("UsageBalanceBar", () => {
  function balanceText(balance: Partial<UsageBalance>, retained = false) {
    const { container } = render(
      <UsageBalanceBar
        balance={{ id: "b", label: "Credits", unit: "credits", ...balance }}
        retained={retained}
      />,
    );
    return { text: container.textContent, fill: meterFill(container) };
  }

  it("shows used over the limit with the share as a meter", () => {
    const { text, fill } = balanceText({ used: 250, limit: 1_000, tone: "warning" });

    expect(text).toBe("Credits250 / 1,000");
    expect(fill?.style.width).toBe("25%");
    expect(fill?.style.backgroundColor).toBe(TONE.warning);
  });

  it("derives what is used from what remains of the limit", () => {
    const { text, fill } = balanceText({ remaining: 400, limit: 1_000 });

    expect(text).toBe("Credits600 / 1,000");
    expect(fill?.style.width).toBe("60%");
    expect(fill?.style.backgroundColor).toBe(TONE.default);
  });

  it("shows a dash against the limit, and no meter, when neither side is known", () => {
    const { text, fill } = balanceText({ limit: 1_000 });

    expect(text).toBe("Credits— / 1,000");
    expect(fill).toBeNull();
  });

  it("shows what remains without inventing a share when there is no limit", () => {
    const { text, fill } = balanceText({ remaining: 12.5, unit: "usd" });

    expect(text).toBe("Credits$12.50 left");
    expect(fill).toBeNull();
  });

  it("shows what was used when that is all the source reports", () => {
    expect(balanceText({ used: 1_234 }).text).toBe("Credits1,234");
  });

  it("shows a dash for a balance with no figures", () => {
    expect(balanceText({}).text).toBe("Credits—");
  });

  it("appends when the balance resets", () => {
    expect(balanceText({ used: 5, resetsAt: "2026-10-12T12:00:00Z" }).text).toBe(
      "Credits5 · resets 2d",
    );
    cleanup();
    expect(balanceText({ used: 5, resetsAt: "2026-10-09T12:00:00Z" }, true).text).toBe(
      "Credits5 · Reset time passed",
    );
  });
});
