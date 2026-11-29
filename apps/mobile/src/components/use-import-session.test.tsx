/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useImportSession, useNavigateToImportedAgent } from "./use-import-session";

interface SheetProps {
  visible: boolean;
  client: unknown;
  serverId: string | null;
  cwd?: string;
  workspaceId?: string;
  onClose: () => void;
  onImported: (agent: { id: string; cwd: string }) => void;
}

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  openProject: vi.fn(),
  toastError: vi.fn(),
  chooseHost: vi.fn(),
  clientFor: vi.fn((serverId: string) => (serverId ? { serverId } : null)),
}));

vi.mock("expo-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/import-session-sheet", () => ({
  ImportSessionSheet: (props: SheetProps) =>
    props.visible ? (
      <div
        data-client={JSON.stringify(props.client)}
        data-cwd={props.cwd}
        data-host={props.serverId}
        data-testid="import-sheet"
        data-workspace={props.workspaceId}
      >
        <button onClick={props.onClose}>close</button>
        <button onClick={() => props.onImported({ id: "agent-9", cwd: "/repo/imported" })}>
          import
        </button>
      </div>
    ) : null,
}));
vi.mock("@/hosts/host-chooser", () => ({ useHostChooser: () => mocks.chooseHost }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: mocks.clientFor }));
vi.mock("@/hooks/use-open-project", () => ({ useOpenProject: () => mocks.openProject }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), copied: vi.fn(), error: mocks.toastError }),
}));

const agent = { id: "agent-1", cwd: "/repo/other" };

describe("useNavigateToImportedAgent", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("opens the imported session once its project is registered", async () => {
    mocks.openProject.mockResolvedValue({ ok: true, project: {} });
    const { result } = renderHook(() => useNavigateToImportedAgent("host-1"));

    await result.current(agent);

    expect(mocks.openProject).toHaveBeenCalledWith("/repo/other");
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("tells the user when the project cannot be opened instead of doing nothing", async () => {
    mocks.openProject.mockResolvedValue({ ok: false, errorCode: null, error: "unsupported" });
    const { result } = renderHook(() => useNavigateToImportedAgent("host-1"));

    await result.current(agent);

    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith("importSession.status.openImportedFailed");
  });

  it("reports a rejected add-project request rather than leaving it unhandled", async () => {
    mocks.openProject.mockRejectedValue(new Error("Transport closed"));
    const { result } = renderHook(() => useNavigateToImportedAgent("host-1"));

    await expect(result.current(agent)).resolves.toBeUndefined();

    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith("importSession.status.openImportedFailed");
  });
});

describe("useImportSession", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function Harness(props: { serverId?: string; cwd?: string; workspaceId?: string }) {
    const { open, sheet } = useImportSession(props);
    return (
      <>
        <button onClick={open}>open</button>
        {sheet}
      </>
    );
  }

  it("opens the sheet straight away on the host it was given", () => {
    render(<Harness serverId="host-1" cwd="/repo" workspaceId="ws-1" />);
    expect(screen.queryByTestId("import-sheet")).toBeNull();

    fireEvent.click(screen.getByText("open"));
    const sheet = screen.getByTestId("import-sheet");
    expect(sheet.dataset).toMatchObject({ host: "host-1", cwd: "/repo", workspace: "ws-1" });
    expect(JSON.parse(sheet.dataset.client ?? "null")).toEqual({ serverId: "host-1" });
    expect(mocks.chooseHost).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("close"));
    expect(screen.queryByTestId("import-sheet")).toBeNull();
  });

  it("asks which host to import from when none was given, then opens on the chosen one", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("open"));
    expect(screen.queryByTestId("import-sheet")).toBeNull();
    expect(mocks.chooseHost).toHaveBeenCalledWith({
      title: "importSession.chooseHostTitle",
      onChooseHost: expect.any(Function),
    });

    const [{ onChooseHost }] = mocks.chooseHost.mock.calls[0] as [
      { onChooseHost: (serverId: string) => void },
    ];
    act(() => onChooseHost("host-2"));
    expect(screen.getByTestId("import-sheet").dataset.host).toBe("host-2");
  });

  it("opens the imported session on the host it was imported from", async () => {
    mocks.openProject.mockResolvedValue({ ok: true, project: {} });
    render(<Harness serverId="host-1" />);
    fireEvent.click(screen.getByText("open"));
    await act(async () => {
      fireEvent.click(screen.getByText("import"));
    });
    expect(mocks.openProject).toHaveBeenCalledWith("/repo/imported");
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(String(mocks.push.mock.calls[0][0])).toContain("host-1");
    expect(String(mocks.push.mock.calls[0][0])).toContain("agent-9");
  });
});
