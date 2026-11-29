/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelDescriptor } from "@/panels/panel-registry";

const h = vi.hoisted(() => ({
  pane: null as unknown,
  root: "/repo" as string | null,
  filePane: null as unknown,
  iconFor: [] as string[],
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/file-pane/pane", () => ({
  FilePane: (props: unknown) => {
    h.filePane = props;
    return <div data-testid="file-pane" />;
  },
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => h.pane }));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => h.root }));
vi.mock("@/components/material-file-icon", () => ({
  createMaterialFileIcon: (fileName: string) => {
    h.iconFor.push(fileName);
    const Icon = () => null;
    Icon.displayName = `icon:${fileName}`;
    return Icon;
  },
}));

const { filePanelRegistration } = await import("./file-panel");
const FilePanel = filePanelRegistration.component;

function describeFile(path: string): PanelDescriptor {
  let descriptor: PanelDescriptor | null = null;
  function Probe() {
    descriptor = filePanelRegistration.useDescriptor(
      { kind: "file", path },
      { serverId: "host-a", workspaceId: "workspace-a", tabId: "tab-1" },
    );
    return null;
  }
  const view = render(<Probe />);
  view.rerender(<Probe />);
  return descriptor!;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.pane = {
    serverId: "host-a",
    workspaceId: "workspace-a",
    target: { kind: "file", path: "src/main.ts", lineStart: 12 },
    fileNavigationRevision: 4,
  };
  h.root = "/repo";
  h.filePane = null;
  h.iconFor = [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("file tab descriptor", () => {
  it("titles the tab with the file name, keeps the path, and picks the icon once", () => {
    const descriptor = describeFile("src/panels/main.ts");

    expect(descriptor).toMatchObject({
      label: "main.ts",
      subtitle: "src/panels/main.ts",
      tooltip: "src/panels/main.ts",
      titleState: "ready",
      statusBucket: null,
    });
    expect((descriptor.icon as { displayName?: string }).displayName).toBe("icon:main.ts");
    expect(h.iconFor).toEqual(["main.ts"]);
  });

  it("takes the last non-empty segment of a path that ends with a separator", () => {
    expect(describeFile("docs/guide/").label).toBe("guide");
  });

  it("falls back to the path itself when it has no segments", () => {
    expect(describeFile("/").label).toBe("/");
  });
});

describe("FilePanel", () => {
  it("says the workspace directory is missing instead of opening the file", () => {
    h.root = null;
    const view = render(<FilePanel />);

    expect(view.container.textContent).toBe("panels.file.directoryMissing");
    expect(screen.queryByTestId("file-pane")).toBeNull();
  });

  it("rejects a tab that is not a file tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = { serverId: "host-a", workspaceId: "workspace-a", target: { kind: "files" } };

    expect(() => render(<FilePanel />)).toThrow(/requires file target/);
  });

  it("opens the target file, at its line, relative to the workspace directory", () => {
    render(<FilePanel />);

    expect(h.filePane).toEqual({
      serverId: "host-a",
      workspaceRoot: "/repo",
      location: { kind: "file", path: "src/main.ts", lineStart: 12 },
      navigationRevision: 4,
    });
  });

  it("starts navigation at revision zero when the pane has not navigated yet", () => {
    h.pane = {
      serverId: "host-a",
      workspaceId: "workspace-a",
      target: { kind: "file", path: "src/main.ts" },
    };
    render(<FilePanel />);

    expect(h.filePane).toMatchObject({ navigationRevision: 0 });
  });
});
