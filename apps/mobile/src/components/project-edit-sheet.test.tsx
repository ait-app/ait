// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ProjectEditFormSnapshot } from "@/projects/edit-form";
import { ProjectEditSheet } from "./project-edit-sheet";

interface PickedFile {
  fileName: string;
  mimeType: string;
  readBytes: () => Promise<Uint8Array>;
}

const env = vi.hoisted(() => ({
  isCompact: false,
  toast: { show: vi.fn() },
  pickFiles: vi.fn(async (): Promise<unknown[] | null> => null),
  importIcon: vi.fn(
    async (_url: string): Promise<unknown> => ({ type: "upload", data: "aWNvbg==" }),
  ),
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => env.isCompact,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => env.toast }));
vi.mock("@/hooks/use-file-picker", () => ({ useFilePicker: () => ({ pickFiles: env.pickFiles }) }));
vi.mock("@/projects/import-project-icon", () => ({ importProjectIconFromUrl: env.importIcon }));
vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: ({ iconDataUri, initial }: { iconDataUri: string | null; initial: string }) => (
    <span data-testid="icon-preview" data-uri={iconDataUri ?? ""}>
      {initial}
    </span>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    children,
    footer,
    onClose,
    testID,
  }: {
    visible: boolean;
    header?: { title: string };
    children: ReactNode;
    footer?: ReactNode;
    onClose: () => void;
    testID?: string;
  }) =>
    visible ? (
      <section data-testid={testID}>
        <h1>{header?.title}</h1>
        {children}
        {footer}
        <button type="button" onClick={onClose}>
          Dismiss sheet
        </button>
      </section>
    ) : null,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    onPress,
    children,
    disabled,
    loading,
    size,
    testID,
  }: {
    onPress: () => void;
    children: ReactNode;
    disabled?: boolean;
    loading?: boolean;
    size?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      data-loading={String(Boolean(loading))}
      data-size={size}
      onClick={onPress}
      disabled={disabled}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    label,
    hint,
    error,
    children,
  }: {
    label: string;
    hint?: string;
    error?: string | null;
    children: ReactNode;
  }) => (
    <fieldset data-field={label}>
      <legend>{label}</legend>
      {children}
      {hint ? <small data-testid={`${label}-hint`}>{hint}</small> : null}
      {error ? <p role="alert">{error}</p> : null}
    </fieldset>
  ),
  FormTextInput: ({
    testID,
    initialValue,
    resetKey,
    onChangeText,
    placeholder,
    editable,
    accessibilityLabel,
  }: {
    testID: string;
    initialValue: string;
    resetKey?: number;
    onChangeText: (value: string) => void;
    placeholder?: string;
    editable?: boolean;
    accessibilityLabel?: string;
  }) => (
    <input
      key={resetKey}
      data-testid={testID}
      aria-label={accessibilityLabel}
      defaultValue={initialValue}
      placeholder={placeholder}
      disabled={editable === false}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

const baseSnapshot: ProjectEditFormSnapshot = {
  projectName: "ait",
  projectCustomName: null,
  hasCustomIcon: false,
  currentIconDataUri: null,
};

function createClient() {
  return {
    renameProject: vi.fn(async (_projectId: string, _name: string | null) => undefined),
    setProjectIcon: vi.fn(async (_projectId: string, _source: unknown) => undefined),
  };
}

function renderSheet(
  options: {
    snapshot?: Partial<ProjectEditFormSnapshot>;
    supportsCustomIcon?: boolean;
    client?: ReturnType<typeof createClient>;
  } = {},
) {
  const client = options.client ?? createClient();
  const onClose = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <ProjectEditSheet
        visible
        onClose={onClose}
        serverId="server-1"
        projectId="project-1"
        projectViewKey="server-1:project-1"
        client={client as unknown as DaemonClient}
        supportsCustomIcon={options.supportsCustomIcon ?? true}
        snapshot={{ ...baseSnapshot, ...options.snapshot }}
      />
    </QueryClientProvider>,
  );
  return { client, onClose, invalidate };
}

const save = () => screen.getByTestId("project-edit-save") as HTMLButtonElement;
const nameInput = () => screen.getByTestId("project-edit-name") as HTMLInputElement;
const urlInput = () => screen.getByTestId("project-edit-image-url") as HTMLInputElement;
const preview = () => screen.getByTestId("icon-preview");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  env.isCompact = false;
  env.pickFiles.mockImplementation(async () => null);
  env.importIcon.mockImplementation(async () => ({ type: "upload", data: "aWNvbg==" }));
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ProjectEditSheet", () => {
  it("starts from the custom name with nothing to save", () => {
    renderSheet({ snapshot: { projectCustomName: "Ait client" } });
    expect(screen.getByRole("heading").textContent).toBe("Edit project");
    expect(nameInput().value).toBe("Ait client");
    expect(nameInput().placeholder).toBe("ait");
    expect(save().disabled).toBe(true);
  });

  it("renames the project, refreshes the project list and closes", async () => {
    const { client, onClose, invalidate } = renderSheet();
    fireEvent.change(nameInput(), { target: { value: "  Ait client  " } });
    expect(save().disabled).toBe(false);

    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(client.renameProject).toHaveBeenCalledWith("project-1", "Ait client");
    expect(client.setProjectIcon).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["projects"] });
    expect(env.toast.show).toHaveBeenCalledWith("Project updated", { variant: "success" });
  });

  it("clears the custom name when the field is emptied", async () => {
    const { client, onClose } = renderSheet({ snapshot: { projectCustomName: "Ait client" } });
    fireEvent.change(nameInput(), { target: { value: "   " } });
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(client.renameProject).toHaveBeenCalledWith("project-1", null);
  });

  it("shows a rename failure under the name and keeps the sheet open for a retry", async () => {
    const client = createClient();
    client.renameProject.mockRejectedValueOnce(new Error("name already taken"));
    const { onClose } = renderSheet({ client });
    fireEvent.change(nameInput(), { target: { value: "Ait client" } });
    fireEvent.click(save());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("name already taken");
    expect(alert.closest("fieldset")?.getAttribute("data-field")).toBe("Name");
    expect(onClose).not.toHaveBeenCalled();
    expect(env.toast.show).not.toHaveBeenCalled();

    // Editing the name again dismisses the stale error.
    fireEvent.change(nameInput(), { target: { value: "Ait" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("previews a picked image, names the file and uploads its bytes as base64", async () => {
    const file: PickedFile = {
      fileName: "logo.png",
      mimeType: "image/png",
      readBytes: async () => new Uint8Array([105, 99, 111, 110]),
    };
    env.pickFiles.mockResolvedValueOnce([file]);
    const { client, onClose } = renderSheet();
    expect(preview().textContent).toBe("AI");
    expect(screen.queryByTestId("project-edit-use-automatic")).toBeNull();

    fireEvent.click(screen.getByTestId("project-edit-choose-image"));
    await waitFor(() =>
      expect(preview().getAttribute("data-uri")).toBe("data:image/png;base64,aWNvbg=="),
    );
    expect(screen.getByTestId("Icon-hint").textContent).toBe("logo.png");
    expect(screen.getByTestId("project-edit-use-automatic")).toBeTruthy();

    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(client.setProjectIcon).toHaveBeenCalledWith("project-1", {
      type: "upload",
      data: "aWNvbg==",
    });
    expect(client.renameProject).not.toHaveBeenCalled();
  });

  it("changes nothing when the file picker is dismissed", async () => {
    renderSheet();
    fireEvent.click(screen.getByTestId("project-edit-choose-image"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(env.pickFiles).toHaveBeenCalledTimes(1);
    expect(save().disabled).toBe(true);
    expect(preview().getAttribute("data-uri")).toBe("");
  });

  it("fetches an image URL on the client and uploads the result after the rename", async () => {
    const calls: string[] = [];
    const client = createClient();
    client.renameProject.mockImplementation(async () => {
      calls.push("rename");
    });
    client.setProjectIcon.mockImplementation(async () => {
      calls.push("icon");
    });
    env.importIcon.mockImplementation(async () => {
      calls.push("import");
      return { type: "upload", data: "ZmV0Y2hlZA==" };
    });
    const { onClose } = renderSheet({ client });
    fireEvent.change(nameInput(), { target: { value: "Ait client" } });
    fireEvent.change(urlInput(), { target: { value: " https://example.com/logo.png " } });

    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(env.importIcon).toHaveBeenCalledWith("https://example.com/logo.png");
    expect(client.setProjectIcon).toHaveBeenCalledWith("project-1", {
      type: "upload",
      data: "ZmV0Y2hlZA==",
    });
    // The icon bytes are acquired first because that step is the likeliest to fail.
    expect(calls).toEqual(["import", "rename", "icon"]);
  });

  it("reports an unreachable image under the icon and renames nothing", async () => {
    env.importIcon.mockRejectedValueOnce(new Error("not an image"));
    const { client, onClose } = renderSheet();
    fireEvent.change(nameInput(), { target: { value: "Ait client" } });
    fireEvent.change(urlInput(), { target: { value: "https://example.com/page" } });
    fireEvent.click(save());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("not an image");
    expect(alert.closest("fieldset")?.getAttribute("data-field")).toBe("Icon");
    expect(client.renameProject).not.toHaveBeenCalled();
    expect(client.setProjectIcon).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("reports a failed icon upload under the icon after the rename went through", async () => {
    const client = createClient();
    client.setProjectIcon.mockRejectedValueOnce(new Error("image too large"));
    env.pickFiles.mockResolvedValueOnce([
      { fileName: "logo.png", mimeType: "image/png", readBytes: async () => new Uint8Array([1]) },
    ]);
    renderSheet({ client });
    fireEvent.change(nameInput(), { target: { value: "Ait client" } });
    fireEvent.click(screen.getByTestId("project-edit-choose-image"));
    await screen.findByTestId("Icon-hint");
    fireEvent.click(save());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("image too large");
    expect(alert.closest("fieldset")?.getAttribute("data-field")).toBe("Icon");
    expect(client.renameProject).toHaveBeenCalledTimes(1);
  });

  it("resets a custom icon to the automatic one and clears the URL box", async () => {
    const { client, onClose } = renderSheet({
      snapshot: { hasCustomIcon: true, currentIconDataUri: "data:image/png;base64,b2xk" },
    });
    expect(preview().getAttribute("data-uri")).toBe("data:image/png;base64,b2xk");
    fireEvent.change(urlInput(), { target: { value: "https://example.com/logo.png" } });

    fireEvent.click(screen.getByTestId("project-edit-use-automatic"));
    expect(urlInput().value).toBe("");
    expect(preview().getAttribute("data-uri")).toBe("");
    expect(screen.queryByTestId("project-edit-use-automatic")).toBeNull();

    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(client.setProjectIcon).toHaveBeenCalledWith("project-1", { type: "automatic" });
    expect(env.importIcon).not.toHaveBeenCalled();
  });

  it("hides the icon field on a host without custom project icons", () => {
    renderSheet({ supportsCustomIcon: false });
    expect(screen.queryByTestId("project-edit-choose-image")).toBeNull();
    expect(screen.queryByTestId("project-edit-image-url")).toBeNull();
    expect(nameInput()).toBeTruthy();
  });

  it("locks the form and ignores dismissal while the save is in flight", async () => {
    const pending = deferred<undefined>();
    const client = createClient();
    client.renameProject.mockReturnValueOnce(pending.promise);
    const { onClose } = renderSheet({ client });
    fireEvent.change(nameInput(), { target: { value: "Ait client" } });
    fireEvent.click(save());

    await waitFor(() => expect(save().getAttribute("data-loading")).toBe("true"));
    expect(nameInput().disabled).toBe(true);
    expect((screen.getByText("Cancel") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Dismiss sheet"));
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("closes without saving on cancel", () => {
    const { client, onClose } = renderSheet();
    fireEvent.change(nameInput(), { target: { value: "Ait client" } });
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(client.renameProject).not.toHaveBeenCalled();
  });

  it("uses a question mark for a project without a usable name and larger controls on compact layouts", () => {
    env.isCompact = true;
    renderSheet({ snapshot: { projectName: "   " } });
    expect(preview().textContent).toBe("?");
    expect(screen.getByTestId("project-edit-choose-image").getAttribute("data-size")).toBe("md");
  });
});
