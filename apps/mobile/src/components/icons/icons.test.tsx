// @vitest-environment jsdom
import type { ComponentType, ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeIcon } from "./claude-icon";
import { CnbIcon } from "./cnb-icon";
import { CodebergIcon } from "./codeberg-icon";
import { CodexIcon } from "./codex-icon";
import { CopilotIcon } from "./copilot-icon";
import { EditorTargetIcon } from "./editor-target-icon";
import { ForgejoIcon } from "./forgejo-icon";
import { GiteaIcon } from "./gitea-icon";
import { GitHubIcon } from "./github-icon";
import { GitLabIcon } from "./gitlab-icon";
import { ManualStatusIcon } from "./manual-status-icon";
import { MiniMaxIcon } from "./minimax-icon";
import { OmpIcon } from "./omp-icon";
import { OpenCodeIcon } from "./opencode-icon";
import { PiIcon } from "./pi-icon";

// The shared SVG stub draws nothing; these keep the markup so the icons can be read.
vi.mock("react-native-svg", () => ({
  default: (props: { children: ReactNode; width: number; height: number; fill?: string }) => (
    <svg fill={props.fill} height={props.height} width={props.width}>
      {props.children}
    </svg>
  ),
  Circle: (props: { stroke?: string; fill?: string }) => (
    <circle fill={props.fill} stroke={props.stroke} />
  ),
  Path: (props: { d: string; fill?: string }) => <path d={props.d} fill={props.fill} />,
}));
vi.mock("lucide-react-native", () => ({
  Folder: (props: { size: number; color?: string }) => (
    <i data-color={props.color} data-icon="folder" data-size={props.size} />
  ),
  SquareTerminal: (props: { size: number; color?: string }) => (
    <i data-color={props.color} data-icon="terminal" data-size={props.size} />
  ),
}));

afterEach(cleanup);

type Icon = ComponentType<{ size?: number; color?: string }>;

/** The colour an icon paints with: on the root for filled marks, on the shapes otherwise. */
function paint(svg: SVGElement): (string | null)[] {
  const root = svg.getAttribute("fill");
  if (root) return [root];
  // An outlined shape is `fill="none"` and carries the colour on its stroke.
  return Array.from(svg.children, (shape) => {
    const fill = shape.getAttribute("fill");
    return fill && fill !== "none" ? fill : shape.getAttribute("stroke");
  });
}

describe("brand and status icons", () => {
  it.each<[string, Icon]>([
    ["Claude", ClaudeIcon],
    ["Codeberg", CodebergIcon],
    ["CNB", CnbIcon],
    ["Codex", CodexIcon],
    ["Copilot", CopilotIcon],
    ["Forgejo", ForgejoIcon],
    ["Gitea", GiteaIcon],
    ["GitHub", GitHubIcon],
    ["GitLab", GitLabIcon],
    ["manual status", ManualStatusIcon],
    ["MiniMax", MiniMaxIcon],
    ["OMP", OmpIcon],
    ["OpenCode", OpenCodeIcon],
    ["Pi", PiIcon],
  ])(
    "%s draws at the size and in the colour it is given, defaulting to the text colour",
    (_name, Icon) => {
      const sized = render(<Icon size={20} color="#123456" />);
      const svg = sized.container.querySelector("svg") as SVGElement;
      expect(svg.getAttribute("width")).toBe("20");
      expect(svg.getAttribute("height")).toBe("20");
      expect(svg.querySelectorAll("path").length).toBeGreaterThan(0);
      expect(new Set(paint(svg))).toEqual(new Set(["#123456"]));
      sized.unmount();

      const plain = render(<Icon />);
      const fallback = plain.container.querySelector("svg") as SVGElement;
      expect(fallback.getAttribute("width")).toBe("16");
      expect(new Set(paint(fallback))).toEqual(new Set(["currentColor"]));
    },
  );
});

describe("EditorTargetIcon", () => {
  it("shows the application's own icon when the desktop supplied one", () => {
    const { container } = render(
      <EditorTargetIcon
        icon={{ kind: "image", dataUrl: "data:image/png;base64,AAAA" }}
        size={24}
      />,
    );
    const image = container.querySelector("img") as HTMLImageElement;
    expect(image.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect((container.firstElementChild as HTMLElement).style.width).toBe("24px");
    expect(container.querySelector("i")).toBeNull();
  });

  it.each([
    ["folder", "folder"],
    ["terminal", "terminal"],
  ] as const)("falls back to the %s symbol", (name, icon) => {
    const { container } = render(
      <EditorTargetIcon icon={{ kind: "symbol", name }} color="#abcdef" />,
    );
    const symbol = container.querySelector("i") as HTMLElement;
    expect(symbol.dataset).toMatchObject({ icon, size: "16", color: "#abcdef" });
  });
});
