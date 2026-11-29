/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { AddRemoteSshHostModal } from "@/components/add-remote-ssh-host-modal";
import { DaemonConnectionTestError } from "@/utils/test-daemon-connection";

const mocks = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string }>,
  probe: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  useHostMutations: () => ({ probeAndUpsertRemoteSshConnection: mocks.probe }),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));

const TOKEN = "a".repeat(32);
const saved = { profile: { serverId: "srv-9" }, serverId: "srv-9", hostname: "build-box" };

function renderModal(props: Partial<Parameters<typeof AddRemoteSshHostModal>[0]> = {}) {
  const onClose = vi.fn();
  render(<AddRemoteSshHostModal visible onClose={onClose} {...props} />);
  return { onClose };
}

function input(testId: string): HTMLInputElement {
  return screen.getByTestId(testId) as HTMLInputElement;
}

function fill(target: string, token: string) {
  fireEvent.change(input("remote-ssh-target-input"), { target: { value: target } });
  fireEvent.change(input("remote-ssh-token-input"), { target: { value: token } });
}

function connect() {
  fireEvent.click(screen.getByTestId("remote-ssh-submit"));
}

beforeEach(() => {
  mocks.hosts = [];
  mocks.probe.mockReset().mockResolvedValue(saved);
});

afterEach(cleanup);

describe("remote SSH host form", () => {
  it("connects through the parsed SSH target with the trimmed token", async () => {
    const onSaved = vi.fn();
    const { onClose } = renderModal({ onSaved });
    expect(screen.getByRole("dialog").textContent).toContain("Remote SSH");
    fill("  ssh://dev@build-box:2222 ", ` ${TOKEN} `);
    connect();
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(mocks.probe).toHaveBeenCalledOnce();
    expect(mocks.probe.mock.calls[0]?.[0]).toMatchObject({
      host: "dev@build-box",
      sshPort: 2222,
      password: TOKEN,
    });
    expect(onSaved).toHaveBeenCalledWith({ ...saved, isNewHost: true });
    expect(onClose).toHaveBeenCalledOnce();
    expect(input("remote-ssh-target-input").value).toBe("");
    expect(input("remote-ssh-token-input").value).toBe("");
  });

  it("recognises a host that is already known", async () => {
    mocks.hosts = [{ serverId: "srv-9" }];
    const onSaved = vi.fn();
    renderModal({ onSaved });
    fill("ssh://dev@build-box", TOKEN);
    fireEvent.keyDown(input("remote-ssh-token-input"), { key: "Enter" });
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(onSaved.mock.calls[0]?.[0].isNewHost).toBe(false);
  });

  it.each([
    ["   ", TOKEN, "SSH host is required"],
    ["ssh://dev@build-box", "short", "Enter the remote Ait server token (32–256 characters)."],
    [
      "ssh://dev@build-box",
      `${"a".repeat(20)} ${"b".repeat(20)}`,
      "Enter the remote Ait server token (32–256 characters).",
    ],
    ["not a target", TOKEN, "Enter a valid ssh:// host"],
  ])("rejects target %j with token %j", (target, token, message) => {
    const { onClose } = renderModal();
    fill(target, token);
    connect();
    expect(screen.getByText(message)).toBeTruthy();
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("explains a failed SSH probe and keeps what was typed", async () => {
    mocks.probe.mockRejectedValueOnce(
      new DaemonConnectionTestError("ssh exited with code 255", { reason: null, lastError: null }),
    );
    const onSaved = vi.fn();
    const { onClose } = renderModal({ onSaved });
    fill("ssh://dev@build-box", TOKEN);
    connect();
    await waitFor(() =>
      expect(screen.getByText("Unable to connect over SSH. ssh exited with code 255")).toBeTruthy(),
    );
    expect(input("remote-ssh-target-input").value).toBe("ssh://dev@build-box");
    expect(screen.getByTestId("remote-ssh-submit").textContent).toBe("Connect");

    mocks.probe.mockRejectedValueOnce(new Error("store write failed"));
    connect();
    await waitFor(() => expect(screen.getByText("Unable to save")).toBeTruthy());
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("locks the form while connecting and ignores attempts to close it", async () => {
    let finish: (value: typeof saved) => void = () => {};
    mocks.probe.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const onCancel = vi.fn();
    const { onClose } = renderModal({ onCancel });
    fill("ssh://dev@build-box", TOKEN);
    connect();
    const submit = screen.getByTestId("remote-ssh-submit");
    await waitFor(() => expect(submit.textContent).toBe("Connecting..."));
    expect(input("remote-ssh-target-input").readOnly).toBe(true);
    connect();
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByLabelText("Close"));
    expect(mocks.probe).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish(saved));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("cancels through onCancel when given, otherwise through onClose, clearing the form", () => {
    const onCancel = vi.fn();
    const first = renderModal({ onCancel });
    fill("", "");
    connect();
    expect(screen.getByText("SSH host is required")).toBeTruthy();
    fill("ssh://dev@build-box", TOKEN);
    fireEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(first.onClose).not.toHaveBeenCalled();
    expect(input("remote-ssh-target-input").value).toBe("");
    expect(screen.queryByText("SSH host is required")).toBeNull();
    cleanup();

    const second = renderModal();
    fireEvent.click(screen.getByText("Cancel"));
    expect(second.onClose).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText("Close"));
    expect(second.onClose).toHaveBeenCalledTimes(2);
  });
});
