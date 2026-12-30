/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnChangesCard, TurnChangesProvider, TurnChangesSlot } from "./card";
import type { TurnChanges } from "./model";

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, values?: { count: number }) => (values ? `${key}(${values.count})` : key),
  };
  return { useTranslation: () => translation };
});
vi.mock("@/components/diff-stat", () => ({
  DiffStat: (props: { additions: number; deletions: number }) => (
    <span data-testid="diff-stat">{`+${props.additions} -${props.deletions}`}</span>
  ),
}));
vi.mock("./checkpoint-actions", () => ({
  TurnCheckpointActions: (props: { workspace: { workspaceId: string }; commit: string }) => (
    <span data-testid="checkpoint">{`${props.workspace.workspaceId} ${props.commit}`}</span>
  ),
}));

const changes: TurnChanges = {
  key: "u1",
  files: [
    { filePath: "/repo/src/a.ts", anchorCallId: "e1", kind: "edited", additions: 3, deletions: 2 },
    { filePath: "/elsewhere/b.ts", anchorCallId: "w1", kind: "added", additions: 4, deletions: 0 },
  ],
  additions: 7,
  deletions: 2,
};

function ControlledCard({
  onOpenFile,
}: {
  onOpenFile: (file: TurnChanges["files"][number]) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <TurnChangesCard
      changes={changes}
      cwd="/repo"
      expanded={expanded}
      onExpandedChange={(_key, next) => setExpanded(next)}
      onOpenFile={onOpenFile}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe("TurnChangesCard", () => {
  it("summarises the turn collapsed and lists its files once expanded", () => {
    render(<ControlledCard onOpenFile={vi.fn()} />);

    expect(screen.getByText("turnChanges.title(2)")).toBeTruthy();
    expect(screen.getByTestId("diff-stat").textContent).toBe("+7 -2");
    expect(screen.queryByTestId("turn-changes-file")).toBeNull();

    fireEvent.click(screen.getByTestId("turn-changes-header"));

    const rows = screen.getAllByTestId("turn-changes-file");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "turnChanges.edited: src/a.ts",
      "turnChanges.added: /elsewhere/b.ts",
    ]);
    expect(screen.getAllByTestId("diff-stat").map((stat) => stat.textContent)).toEqual([
      "+7 -2",
      "+3 -2",
      "+4 -0",
    ]);
  });

  it("identifies a deleted path in the recorded diff", () => {
    render(
      <TurnChangesCard
        changes={{ ...changes, files: [{ ...changes.files[0]!, kind: "deleted" }] }}
        cwd="/repo"
        expanded
        onExpandedChange={vi.fn()}
        onOpenFile={vi.fn()}
      />,
    );
    expect(screen.getByTestId("turn-changes-file").getAttribute("aria-label")).toBe(
      "workspace.git.diff.deletedFile: src/a.ts",
    );
  });

  it("opens a file by its reported path", () => {
    const onOpenFile = vi.fn();
    render(<ControlledCard onOpenFile={onOpenFile} />);

    fireEvent.click(screen.getByTestId("turn-changes-header"));
    fireEvent.click(screen.getAllByTestId("turn-changes-file")[0]!);

    expect(onOpenFile).toHaveBeenCalledWith(changes.files[0]);
  });
});

describe("TurnChangesSlot", () => {
  it("renders nothing for a turn without file changes", () => {
    const actions = {
      cwd: "/repo",
      expandedKeys: new Set<string>(),
      onExpandedChange: vi.fn(),
      onOpenFile: vi.fn(),
    };
    render(
      <TurnChangesProvider value={actions}>
        <TurnChangesSlot changes={null} />
      </TurnChangesProvider>,
    );

    expect(screen.queryByTestId("turn-changes-card")).toBeNull();
  });

  it("reads the turn's expansion from the stream", () => {
    const onExpandedChange = vi.fn();
    render(
      <TurnChangesProvider
        value={{
          cwd: "/repo",
          expandedKeys: new Set(["u1"]),
          onExpandedChange,
          onOpenFile: vi.fn(),
        }}
      >
        <TurnChangesSlot changes={changes} />
      </TurnChangesProvider>,
    );

    expect(screen.getAllByTestId("turn-changes-file")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("turn-changes-header"));
    expect(onExpandedChange).toHaveBeenCalledWith("u1", false);
  });

  it("offers the turn's checkpoint for the stream's workspace once expanded", () => {
    const actions = {
      cwd: "/repo",
      workspace: { serverId: "host", workspaceId: "ws-1" },
      expandedKeys: new Set<string>(),
      onExpandedChange: vi.fn(),
      onOpenFile: vi.fn(),
    };
    const saved = { ...changes, checkpoint: { backend: "worktree", commit: "c0ffee" } };
    const slot = (
      value: typeof actions | (Omit<typeof actions, "workspace"> & { workspace: null }),
    ) => (
      <TurnChangesProvider value={value}>
        <TurnChangesSlot changes={saved} />
      </TurnChangesProvider>
    );
    const { rerender } = render(slot(actions));
    expect(screen.queryByTestId("checkpoint")).toBeNull();

    const expanded = { ...actions, expandedKeys: new Set(["u1"]) };
    rerender(slot(expanded));
    expect(screen.getByTestId("checkpoint").textContent).toBe("ws-1 c0ffee");
    rerender(slot({ ...expanded, workspace: null }));
    expect(screen.queryByTestId("checkpoint")).toBeNull();
  });
});
