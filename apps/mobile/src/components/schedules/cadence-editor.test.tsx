// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ScheduleFormCadence } from "@/schedules/schedule-cadence-options";
import { describeCron } from "@/utils/schedule-format";
import { CadenceEditor } from "./cadence-editor";

// The picker's popover has its own tests. Here each option is a button that picks it, and the
// trigger shows what the field reports as selected.
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    options,
    onChange,
    selectedDisplay,
    triggerTestID,
  }: {
    options: { id: string; value: string; label: string }[];
    onChange: (value: string) => void;
    selectedDisplay: { label: string } | null;
    triggerTestID: string;
  }) => (
    <div>
      <span data-testid={triggerTestID}>{selectedDisplay?.label ?? ""}</span>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          data-testid={`${triggerTestID}:${option.id}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

const onChange = vi.fn();

function Editor({ initial, error }: { initial: ScheduleFormCadence; error?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <CadenceEditor
      value={value}
      error={error}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}

function input(testID: string): HTMLInputElement {
  return screen.getByTestId(testID) as HTMLInputElement;
}

function type(testID: string, value: string) {
  fireEvent.change(input(testID), { target: { value } });
}

function expectFrequency(id: string) {
  expect(screen.getByTestId(`schedule-cadence-preset-${id}`).getAttribute("aria-selected")).toBe(
    "true",
  );
}

function lastCadence(): ScheduleFormCadence {
  return onChange.mock.calls.at(-1)?.[0] as ScheduleFormCadence;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("CadenceEditor kind", () => {
  it("switches between an interval and a calendar, starting each from a sensible default", () => {
    render(<Editor initial={{ type: "every", everyMs: 30 * 60_000 }} />);

    fireEvent.click(screen.getByTestId("schedule-cadence-kind-every"));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("schedule-cadence-preset-daily"));
    expect(lastCadence()).toMatchObject({
      type: "cron",
      expression: "0 9 * * *",
    });
    expect(input("cadence-cron-expression").value).toBe("0 9 * * *");
    expect(screen.getByTestId("schedule-cadence-preset-daily").getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.click(screen.getByTestId("schedule-cadence-kind-every"));
    expect(lastCadence()).toEqual({ type: "every", everyMs: 3_600_000 });
  });
});

describe("CadenceEditor merged trigger row", () => {
  it("keeps custom selected when chosen from a fixed interval", () => {
    render(<Editor initial={{ type: "every", everyMs: 30 * 60_000 }} />);
    fireEvent.click(screen.getByTestId("schedule-cadence-preset-custom"));
    expect(lastCadence()).toMatchObject({ type: "cron", expression: "0 9 * * *" });
    expect(screen.getByTestId("schedule-cadence-preset-custom").getAttribute("aria-selected")).toBe(
      "true",
    );
  });
});

describe("CadenceEditor interval", () => {
  it("reports the interval as the amount and unit change, and zero for an invalid amount", () => {
    render(<Editor initial={{ type: "every", everyMs: 2 * 3_600_000 }} />);
    expect(input("cadence-interval-amount").value).toBe("2");
    expect(screen.getByTestId("cadence-interval-unit").textContent).toBe(
      i18n.t("schedules.cadence.units.hours"),
    );

    type("cadence-interval-amount", "15");
    expect(lastCadence()).toEqual({
      type: "every",
      everyMs: 15 * 3_600_000,
    });

    fireEvent.click(screen.getByTestId("cadence-interval-unit:minutes"));
    expect(lastCadence()).toEqual({ type: "every", everyMs: 15 * 60_000 });

    type("cadence-interval-amount", "0");
    expect(lastCadence()).toEqual({ type: "every", everyMs: 0 });

    fireEvent.click(screen.getByTestId("cadence-interval-unit:days"));
    expect(lastCadence()).toEqual({ type: "every", everyMs: 0 });
  });

  it("shows the error it is given", () => {
    render(<Editor initial={{ type: "every", everyMs: 60_000 }} error="Too often" />);

    expect(screen.getByText("Too often")).toBeTruthy();
  });
});

describe("CadenceEditor calendar", () => {
  const daily = {
    type: "cron",
    expression: "0 9 * * *",
    timezone: "UTC",
  } as const;

  it("builds the expression from the chosen frequency, keeping the time", () => {
    render(<Editor initial={daily} />);
    expectFrequency("daily");
    expect(input("cadence-builder-time").value).toBe("09:00");

    fireEvent.click(screen.getByTestId("schedule-cadence-preset-weekly"));

    expect(lastCadence()).toEqual({
      type: "cron",
      expression: "0 9 * * 1-5",
      timezone: "UTC",
    });
    expect(input("cadence-cron-expression").value).toBe("0 9 * * 1-5");
  });

  it("keeps the frequency while its numbers are edited", () => {
    render(<Editor initial={daily} />);

    type("cadence-builder-time", "18:30");
    expect(lastCadence()).toEqual({
      type: "cron",
      expression: "30 18 * * *",
      timezone: "UTC",
    });
    expectFrequency("daily");

    fireEvent.click(screen.getByTestId("schedule-cadence-preset-weekly"));
    fireEvent.click(screen.getByTestId("cadence-weekday-5"));
    expect(lastCadence()).toMatchObject({ expression: "30 18 * * 1-4" });
    expectFrequency("weekly");
  });

  it("follows an expression typed by hand to the frequency that builds it", () => {
    render(<Editor initial={daily} />);

    type("cadence-cron-expression", "0 10 * * *");
    expectFrequency("daily");
    expect(input("cadence-builder-time").value).toBe("10:00");

    type("cadence-cron-expression", "*/10 * * * *");
    expectFrequency("minutes");
    expect(input("cadence-builder-everyMinutes").value).toBe("10");

    type("cadence-cron-expression", "0 9-17 * * 1-5");
    expectFrequency("custom");
    expect(screen.queryByTestId("cadence-builder-everyMinutes")).toBeNull();
  });

  it("explains a builder value it cannot use and reports no valid expression", () => {
    render(<Editor initial={daily} />);

    type("cadence-builder-time", "25:00");

    expect(lastCadence()).toEqual({
      type: "cron",
      expression: "",
      timezone: "UTC",
    });
    expect(
      screen.getAllByText(i18n.t("schedules.cadence.builder.invalidTime")).length,
    ).toBeGreaterThan(0);
    expect(input("cadence-cron-expression").value).toBe("0 9 * * *");
  });

  it("previews the cycle and the next runs", () => {
    render(<Editor initial={daily} />);

    expect(screen.getByTestId("cadence-cron-summary").textContent).toBe(
      describeCron(daily, i18n.t, "en", { withTimezone: false }),
    );
    expect(screen.getAllByTestId("cadence-cron-upcoming-run")).toHaveLength(5);

    type("cadence-cron-expression", "0 9 30 2 *");
    expect(screen.getByTestId("cadence-cron-never")).toBeTruthy();
  });

  it("explains an invalid expression instead of previewing it", () => {
    render(<Editor initial={daily} />);

    type("cadence-cron-expression", "  0 9 * *  ");
    expect(lastCadence()).toEqual({
      type: "cron",
      expression: "0 9 * *",
      timezone: "UTC",
    });
    expect(screen.getByText(i18n.t("schedules.cronErrors.fields"))).toBeTruthy();
    expect(screen.queryByTestId("cadence-cron-preview")).toBeNull();

    type("cadence-cron-expression", "");
    expect(screen.getByText(i18n.t("schedules.cronErrors.required"))).toBeTruthy();
    expect(screen.queryByTestId("cadence-cron-preview")).toBeNull();
  });

  it("keeps the expression when the time zone changes", () => {
    render(<Editor initial={daily} />);

    fireEvent.click(screen.getByTestId("cadence-timezone:Asia/Tokyo"));

    expect(lastCadence()).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "Asia/Tokyo",
    });
  });

  it("prefers the error it is given over its own description", () => {
    render(<Editor initial={daily} error="Host rejected this schedule" />);

    expect(screen.getByText("Host rejected this schedule")).toBeTruthy();
  });
});

describe("CadenceEditor weekly shortcuts", () => {
  it("applies a weekday shortcut and highlights the one that matches", () => {
    render(<Editor initial={{ type: "cron", expression: "0 9 * * 1", timezone: "UTC" }} />);

    fireEvent.click(screen.getByTestId("cadence-weekday-shortcut-weekends"));

    expect(lastCadence()).toMatchObject({ expression: "0 9 * * 0,6" });
    expect(
      screen.getByTestId("cadence-weekday-shortcut-weekends").getAttribute("aria-selected"),
    ).toBe("true");
  });
});
