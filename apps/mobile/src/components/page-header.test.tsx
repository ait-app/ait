/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageHeader } from "./page-header";

const layout = vi.hoisted(() => ({ compact: false }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => layout.compact }));

afterEach(() => {
  cleanup();
  layout.compact = false;
});

describe("PageHeader", () => {
  it("shows the title, description and actions on wide layouts", () => {
    const view = render(
      <PageHeader
        title="Schedules"
        description="Run agents on a timer."
        actions={<span>act</span>}
      />,
    );
    expect(view.getByTestId("page-header-title").textContent).toBe("Schedules");
    expect(view.getByTestId("page-header-description").textContent).toBe("Run agents on a timer.");
    expect(view.getByText("act")).toBeTruthy();
  });

  it("drops the title on compact layouts where the window header names the page", () => {
    layout.compact = true;
    const view = render(<PageHeader title="Schedules" description="Run agents on a timer." />);
    expect(view.queryByTestId("page-header-title")).toBeNull();
    expect(view.getByTestId("page-header-description")).toBeTruthy();
  });

  it("renders nothing on compact layouts without a description or actions", () => {
    layout.compact = true;
    const view = render(<PageHeader title="Schedules" />);
    expect(view.queryByTestId("page-header")).toBeNull();
  });
});
