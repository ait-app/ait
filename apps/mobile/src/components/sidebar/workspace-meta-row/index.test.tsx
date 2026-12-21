// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrHint } from "@/git/pr-hint";
import { i18n } from "@/i18n/i18next";
import { WorkspaceMetaRow } from "./index";

const sidebar = vi.hoisted(() => ({
  rowItems: {} as Record<string, boolean>,
  checksDisplay: "iconAndText" as "iconAndText" | "icon" | "none",
  openExternalUrl: vi.fn(async () => {}),
}));

vi.mock("@/components/sidebar/display-preferences/model", () => ({
  useSidebarMetaPreferences: () => ({
    rowItems: sidebar.rowItems,
    checksDisplay: sidebar.checksDisplay,
  }),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: sidebar.openExternalUrl }));
vi.mock("@/git/pull-request-state-icon", () => ({
  PullRequestStateIcon: ({ state }: { state: string }) => <i data-testid={`pr-state-${state}`} />,
}));
// The shared SVG stub draws nothing; these keep the shapes so the indicator can be read.
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children: ReactNode }) => <svg>{children}</svg>,
  Circle: (props: { r: number; fill?: string; stroke?: string }) => (
    <circle r={props.r} fill={props.fill} stroke={props.stroke} />
  ),
  Path: (props: { d: string; fill?: string; stroke?: string }) => (
    <path d={props.d} fill={props.fill} stroke={props.stroke} />
  ),
}));
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  ExternalLink: () => <i data-testid="external-link-icon" />,
}));

const pr: PrHint = {
  url: "https://github.com/ait-app/ait/pull/42",
  number: 42,
  state: "open",
  forge: "github",
};

function check(status: string) {
  return { name: status, url: null, status } as NonNullable<PrHint["checks"]>[number];
}

type Props = ComponentProps<typeof WorkspaceMetaRow>;
function mount(props: Partial<Props> = {}) {
  return render(
    <WorkspaceMetaRow
      currentBranch={null}
      hostBadge={null}
      prHint={null}
      projectName={null}
      serviceSummary={null}
      {...props}
    />,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  sidebar.rowItems = {
    branch: true,
    project: true,
    host: true,
    changeRequest: true,
    services: true,
    labels: true,
  };
  sidebar.checksDisplay = "iconAndText";
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WorkspaceMetaRow", () => {
  it("renders nothing for a workspace with nothing to say", () => {
    const view = mount();
    expect(view.container.childElementCount).toBe(0);
  });

  it("lists what it knows as peers separated by dots", () => {
    const view = mount({
      currentBranch: "fix-login",
      projectName: "ait",
      hostBadge: { serverId: "laptop", label: "Laptop", color: "blue", showLabel: true },
      prHint: pr,
      serviceSummary: { name: "web", health: "healthy" },
      labels: [{ name: "urgent", color: "red" }],
    });
    expect(screen.getByTestId("sidebar-workspace-branch").textContent).toBe("fix-login");
    expect(screen.getByTestId("sidebar-workspace-project").textContent).toBe("ait");
    expect(screen.getByTestId("host-badge-laptop").textContent).toBe("Laptop");
    expect(screen.getByTestId("workspace-service").textContent).toBe("web");
    expect(screen.getByTestId("workspace-label-chip-urgent").textContent).toBe("urgent");
    expect(view.container.textContent).toBe("fix-login·ait·Laptop·42·web·urgent");
  });

  it("leaves out what the display preferences turned off", () => {
    sidebar.rowItems = { ...sidebar.rowItems, branch: false, services: false };
    const view = mount({
      currentBranch: "fix-login",
      projectName: "ait",
      serviceSummary: { name: "web", health: "healthy" },
    });
    expect(view.container.textContent).toBe("ait");
  });

  it("marks an unhealthy service", () => {
    mount({ serviceSummary: { name: "api", health: "unhealthy" } });
    expect(screen.getByTestId("workspace-service-unhealthy").textContent).toBe("api");
    expect(screen.queryByTestId("workspace-service")).toBeNull();
  });

  it("opens the pull request without pressing the row behind it", () => {
    const onRowClick = vi.fn();
    render(
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- stands in for the row
      <div onClick={onRowClick}>
        <WorkspaceMetaRow
          currentBranch={null}
          hostBadge={null}
          prHint={pr}
          projectName={null}
          serviceSummary={null}
        />
      </div>,
    );
    const link = screen.getByLabelText("Pull request #42");
    expect(link.textContent).toBe("42");
    fireEvent.click(link);
    expect(sidebar.openExternalUrl).toHaveBeenCalledWith(pr.url);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("swaps the pull request's state mark for a link arrow while hovered", () => {
    mount({ prHint: pr });
    const link = screen.getByLabelText("Pull request #42");
    expect(screen.getByTestId("pr-state-open")).toBeTruthy();
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(screen.getByTestId("external-link-icon")).toBeTruthy();
    expect(screen.queryByTestId("pr-state-open")).toBeNull();
    fireEvent.pointerLeave(link, { pointerType: "mouse" });
    expect(screen.getByTestId("pr-state-open")).toBeTruthy();
  });

  it.each([
    ["draft", "42 Draft"],
    ["merged", "42 Merged"],
    ["closed", "42 Closed"],
  ] as const)("says when the pull request is %s", (state, text) => {
    mount({ prHint: { ...pr, state } });
    expect(screen.getByLabelText("Pull request #42").textContent).toBe(text);
  });
});

describe("checks on the meta row", () => {
  it("identifies checks that need manual action", () => {
    const manual = { ...check("pending"), traits: ["manual", "action_required"] };
    mount({ prHint: { ...pr, checks: [manual, check("pending")] } });
    expect(screen.getByLabelText("Action required: 1").textContent).toBe("Action required: 1");
  });

  it.each([
    ["passed", [check("success"), check("skipped")], "Checks passed"],
    ["failed", [check("success"), check("failure"), check("pending")], "Checks failed"],
    ["running", [check("success"), check("pending")], "Checks running"],
  ] as const)("names a %s run", (state, checks, accessibleName) => {
    sidebar.rowItems = { ...sidebar.rowItems, changeRequest: false };
    mount({ prHint: { ...pr, checks: [...checks] } });
    const item = screen.getByTestId(`sidebar-workspace-checks-${state}`);
    expect(item.textContent).toBe(state);
    expect(item.getAttribute("aria-label")).toBe(accessibleName);
  });

  it("keeps the accessible name when only the icon is shown", () => {
    sidebar.checksDisplay = "icon";
    mount({ prHint: { ...pr, checksStatus: "success" } });
    const item = screen.getByTestId("sidebar-workspace-checks-passed");
    expect(item.textContent).toBe("");
    expect(item.getAttribute("aria-label")).toBe("Checks passed");
  });

  it("can be hidden altogether", () => {
    sidebar.checksDisplay = "none";
    mount({ prHint: { ...pr, checksStatus: "failure" } });
    expect(screen.queryByTestId("sidebar-workspace-checks-failed")).toBeNull();
  });

  function shapes(testID: string) {
    const svg = screen.getByTestId(testID).querySelector("svg") as SVGElement;
    return {
      circles: Array.from(svg.querySelectorAll("circle")),
      paths: Array.from(svg.querySelectorAll("path")),
    };
  }

  it("draws a tick for a passed run and a cross for a failed one, in the status colours", () => {
    mount({ prHint: { ...pr, checksStatus: "success" } });
    const passed = shapes("sidebar-workspace-checks-passed");
    expect(passed.circles).toHaveLength(1);
    expect(passed.circles[0].getAttribute("stroke")).toBe("#15803d");
    expect(passed.paths.map((path) => path.getAttribute("d"))).toEqual([
      "M8 12.5 L11 15.5 L16.5 9",
    ]);
    cleanup();

    mount({ prHint: { ...pr, checksStatus: "failure" } });
    const failed = shapes("sidebar-workspace-checks-failed");
    expect(failed.circles[0].getAttribute("stroke")).toBe("#b91c1c");
    expect(failed.paths.map((path) => path.getAttribute("d"))).toEqual([
      "M8.5 8.5 L15.5 15.5 M15.5 8.5 L8.5 15.5",
    ]);
  });

  it("fills a pie clockwise from twelve as a running run's checks finish", () => {
    // Nothing finished yet: only the outline.
    mount({ prHint: { ...pr, checksStatus: "pending" } });
    const empty = shapes("sidebar-workspace-checks-running");
    expect(empty.circles).toHaveLength(1);
    expect(empty.paths).toHaveLength(0);
    cleanup();

    // One of four: a quarter wedge ending at three o'clock.
    mount({
      prHint: {
        ...pr,
        checks: [check("success"), check("pending"), check("pending"), check("pending")],
      },
    });
    const quarter = shapes("sidebar-workspace-checks-running").paths;
    expect(quarter).toHaveLength(1);
    expect(quarter[0].getAttribute("d")).toMatch(/^M 12 12 L 12 5 A 7 7 0 0 1 19 12(\.0+)? Z$/);
    expect(quarter[0].getAttribute("fill")).toBe("#d97706");
    cleanup();

    // Three of four: past the half, so the arc takes the long way round to nine o'clock.
    mount({
      prHint: {
        ...pr,
        checks: [check("success"), check("success"), check("success"), check("pending")],
      },
    });
    const threeQuarters =
      shapes("sidebar-workspace-checks-running").paths[0].getAttribute("d") ?? "";
    const [, largeArc, endX, endY] =
      /A 7 7 0 (\d) 1 (-?[\d.e-]+) (-?[\d.e-]+) Z$/.exec(threeQuarters) ?? [];
    expect(largeArc).toBe("1");
    expect(Number(endX)).toBeCloseTo(5);
    expect(Number(endY)).toBeCloseTo(12);
  });
});
