/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alert } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { AddHostModal } from "@/components/add-host-modal";
import { DaemonConnectionTestError } from "@/utils/test-daemon-connection";

const mocks = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string }>,
  probe: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  useHostMutations: () => ({ probeAndUpsertDirectConnection: mocks.probe }),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));

const saved = { profile: { serverId: "srv-1" }, serverId: "srv-1", hostname: "studio" };

function renderModal(props: Partial<Parameters<typeof AddHostModal>[0]> = {}) {
  const onClose = vi.fn();
  render(<AddHostModal visible onClose={onClose} {...props} />);
  return { onClose };
}

function input(testId: string): HTMLInputElement {
  return screen.getByTestId(testId) as HTMLInputElement;
}

function type(testId: string, value: string) {
  fireEvent.change(input(testId), { target: { value } });
}

function connect() {
  fireEvent.click(screen.getByTestId("direct-host-submit"));
}

beforeEach(() => {
  mocks.hosts = [];
  mocks.probe.mockReset().mockResolvedValue(saved);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("direct connection form", () => {
  it("connects to the default local endpoint and reports a new host", async () => {
    const onSaved = vi.fn();
    const { onClose } = renderModal({ onSaved });
    expect(screen.getByRole("dialog").textContent).toContain("Direct connection");
    expect(input("direct-host-input").value).toBe("127.0.0.1");
    expect(input("direct-port-input").value).toBe("7316");
    connect();
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(mocks.probe).toHaveBeenCalledWith({ endpoint: "127.0.0.1:7316", useTls: false });
    expect(onSaved).toHaveBeenCalledWith({ ...saved, isNewHost: true });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("sends the typed host, port, TLS choice and token, and recognises a known host", async () => {
    mocks.hosts = [{ serverId: "srv-1" }];
    const onSaved = vi.fn();
    renderModal({ onSaved });
    type("direct-host-input", " studio.lan ");
    type("direct-port-input", "8443");
    type("direct-password-input", "s3cret");
    expect(screen.queryByTestId("direct-ssl-toggle-checked")).toBeNull();
    fireEvent.click(screen.getByTestId("direct-ssl-toggle"));
    expect(screen.getByTestId("direct-ssl-toggle-checked")).toBeTruthy();
    fireEvent.keyDown(input("direct-password-input"), { key: "Enter" });
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(mocks.probe).toHaveBeenCalledWith({
      endpoint: "studio.lan:8443",
      useTls: true,
      password: "s3cret",
    });
    expect(onSaved.mock.calls[0]?.[0].isNewHost).toBe(false);
  });

  it("restores the defaults after a successful connection", async () => {
    renderModal();
    type("direct-host-input", "studio.lan");
    type("direct-password-input", "s3cret");
    fireEvent.click(screen.getByTestId("direct-ssl-toggle"));
    connect();
    await waitFor(() => expect(input("direct-host-input").value).toBe("127.0.0.1"));
    expect(input("direct-password-input").value).toBe("");
    expect(screen.queryByTestId("direct-ssl-toggle-checked")).toBeNull();
  });

  it.each([
    ["direct-host-input", "   ", "Host is required"],
    ["direct-port-input", "70000", "Port must be between 1 and 65535"],
    ["direct-port-input", "abc", "Port must be between 1 and 65535"],
  ])("rejects %s = %j before contacting the host", async (field, value, message) => {
    const { onClose } = renderModal();
    type(field, value);
    connect();
    expect(screen.getByText(message)).toBeTruthy();
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows and hides the token", () => {
    renderModal();
    const toggle = screen.getByTestId("direct-password-visibility-toggle");
    expect(input("direct-password-input").type).toBe("password");
    expect(toggle.getAttribute("aria-label")).toBe("Show password");
    fireEvent.click(toggle);
    expect(input("direct-password-input").type).toBe("text");
    expect(toggle.getAttribute("aria-label")).toBe("Hide password");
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
    connect();
    const submit = screen.getByTestId("direct-host-submit");
    await waitFor(() => expect(submit.textContent).toBe("Connecting..."));
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(input("direct-host-input").readOnly).toBe(true);
    connect();
    fireEvent.click(screen.getByLabelText("Close"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(mocks.probe).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => finish(saved));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("cancels through onCancel when given, otherwise through onClose, and resets the form", () => {
    const onCancel = vi.fn();
    const first = renderModal({ onCancel });
    type("direct-host-input", "studio.lan");
    fireEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(first.onClose).not.toHaveBeenCalled();
    expect(input("direct-host-input").value).toBe("127.0.0.1");
    cleanup();

    const second = renderModal();
    fireEvent.click(screen.getByText("Cancel"));
    expect(second.onClose).toHaveBeenCalledOnce();
  });

  it("closes on Escape and from the header button, clearing a previous error", () => {
    const { onClose } = renderModal();
    type("direct-host-input", "");
    connect();
    expect(screen.getByText("Host is required")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Host is required")).toBeNull();
    fireEvent.click(screen.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("failed direct connections", () => {
  it.each([
    [new Error("connect ETIMEDOUT: timed out"), "Connection timed out. Check the host/port"],
    [new Error("ECONNREFUSED"), "Connection refused. Is the server running at this address?"],
    [new Error("getaddrinfo ENOTFOUND studio"), "Host not found."],
    [new Error("EHOSTUNREACH"), "Host is unreachable."],
    [new Error("self signed certificate"), "TLS error."],
    [new Error("weird"), "Unable to connect. Check the host/port"],
    ["not an error", "Unable to connect. Check the host/port"],
  ])("explains %s", async (cause, explanation) => {
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => {});
    mocks.probe.mockRejectedValue(cause);
    const onSaved = vi.fn();
    const { onClose } = renderModal({ onSaved });
    connect();
    await waitFor(() => expect(alert).toHaveBeenCalledOnce());
    const [title, message] = alert.mock.calls[0] ?? [];
    expect(title).toBe("Connection failed");
    expect(message).toContain("We failed to connect to ");
    expect(message).toContain("127.0.0.1:7316");
    expect(message).toContain(explanation);
    if (cause instanceof Error) expect(message).toContain(`Details: ${cause.message}`);
    else expect(message).not.toContain("Details:");
    // The same text stays in the form, and the form is usable again.
    expect(screen.getByRole("dialog").textContent).toContain(explanation);
    expect(screen.getByTestId("direct-host-submit").textContent).toBe("Connect");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names a rejected token rather than the transport code", async () => {
    vi.spyOn(Alert, "alert").mockImplementation(() => {});
    mocks.probe.mockRejectedValue(
      new DaemonConnectionTestError("closed", {
        reason: "code 4001",
        lastError: null,
        incorrectPassword: true,
      }),
    );
    renderModal();
    connect();
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "Incorrect password. Check the password and try again.",
      ),
    );
    expect(screen.getByRole("dialog").textContent).toContain("Details: code 4001");
  });
});

describe("advanced connection URI", () => {
  function openAdvanced() {
    fireEvent.click(screen.getByTestId("direct-host-advanced-toggle"));
  }

  it("starts from the fields and is applied back to them when edited", () => {
    renderModal();
    type("direct-host-input", "studio.lan");
    const toggle = screen.getByTestId("direct-host-advanced-toggle");
    expect(toggle.getAttribute("aria-label")).toBe("Show advanced");
    expect(screen.queryByTestId("direct-host-uri-input")).toBeNull();
    openAdvanced();
    expect(toggle.getAttribute("aria-label")).toBe("Hide advanced");
    expect(input("direct-host-uri-input").value).toContain("studio.lan:7316");

    type("direct-host-uri-input", "tcp://10.0.0.5:9000");
    openAdvanced();
    expect(screen.queryByTestId("direct-host-uri-input")).toBeNull();
    expect(input("direct-host-input").value).toBe("10.0.0.5");
    expect(input("direct-port-input").value).toBe("9000");
  });

  it("keeps field edits made while an untouched URI is open", async () => {
    renderModal();
    openAdvanced();
    type("direct-host-input", "edited.lan");
    fireEvent.keyDown(input("direct-host-uri-input"), { key: "Enter" });
    expect(screen.queryByTestId("direct-host-uri-input")).toBeNull();
    expect(input("direct-host-input").value).toBe("edited.lan");
    connect();
    await waitFor(() => expect(mocks.probe).toHaveBeenCalledOnce());
    expect(mocks.probe.mock.calls[0]?.[0].endpoint).toBe("edited.lan:7316");
  });

  it("connects with a typed URI while the section is open", async () => {
    renderModal();
    openAdvanced();
    type("direct-host-uri-input", "tcp://10.0.0.5:9000");
    connect();
    await waitFor(() => expect(mocks.probe).toHaveBeenCalledOnce());
    expect(mocks.probe.mock.calls[0]?.[0]).toMatchObject({ endpoint: "10.0.0.5:9000" });
  });

  it("keeps an unparseable URI open and says it is invalid", () => {
    renderModal();
    openAdvanced();
    type("direct-host-uri-input", "not a uri");
    openAdvanced();
    expect(screen.getByText("Invalid connection")).toBeTruthy();
    expect(input("direct-host-uri-input").value).toBe("not a uri");
    connect();
    expect(screen.getByText("Invalid connection")).toBeTruthy();
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it("opens empty when the fields do not form a connection yet", () => {
    renderModal();
    type("direct-host-input", "");
    openAdvanced();
    expect(input("direct-host-uri-input").value).toBe("");
  });
});
