// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleFormModel, ScheduleFormState } from "./schedule-form-model";
import { useScheduleFormProviderSnapshot } from "./use-schedule-form-provider-snapshot";

const h = vi.hoisted(() => ({
  entries: { current: undefined as unknown[] | undefined },
  useProvidersSnapshot: vi.fn(),
}));

vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: (serverId: string | null, options: unknown) => {
    h.useProvidersSnapshot(serverId, options);
    return { entries: h.entries.current };
  },
}));

function formState(patch: Partial<ScheduleFormState> = {}): ScheduleFormState {
  return {
    targetKind: "new-agent",
    selectedServerId: "local",
    workingDir: "/repo",
    providerSnapshotRequest: null,
    ...patch,
  } as ScheduleFormState;
}

function setup(state: ScheduleFormState, live: ScheduleFormState = state) {
  const model = { getState: () => live, applyProviderSnapshot: vi.fn() };
  const view = renderHook(() =>
    useScheduleFormProviderSnapshot(model as unknown as ScheduleFormModel, state),
  );
  return { ...view, model };
}

beforeEach(() => {
  h.entries.current = [{ provider: "codex" }];
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useScheduleFormProviderSnapshot", () => {
  it("loads providers for the form's host and directory and applies them", () => {
    const { result, model } = setup(formState());

    expect(h.useProvidersSnapshot).toHaveBeenCalledWith("local", { cwd: "/repo", enabled: true });
    expect(model.applyProviderSnapshot).toHaveBeenCalledExactlyOnceWith("local", {
      entries: h.entries.current,
    });
    expect(result.current.entries).toBe(h.entries.current);
  });

  it("prefers the pending snapshot request over the form's current selection", () => {
    const state = formState({
      providerSnapshotRequest: { serverId: "remote", cwd: "/srv/app" },
    } as Partial<ScheduleFormState>);
    const { model } = setup(
      state,
      formState({ selectedServerId: "remote", workingDir: "/srv/app/" }),
    );

    expect(h.useProvidersSnapshot).toHaveBeenCalledWith("remote", {
      cwd: "/srv/app",
      enabled: true,
    });
    expect(model.applyProviderSnapshot).toHaveBeenCalledExactlyOnceWith("remote", {
      entries: h.entries.current,
    });
  });

  it("discards a snapshot once the form has moved to another host or directory", () => {
    const otherHost = setup(formState(), formState({ selectedServerId: "remote" }));
    expect(otherHost.model.applyProviderSnapshot).not.toHaveBeenCalled();
    cleanup();

    const otherDir = setup(formState(), formState({ workingDir: "/elsewhere" }));
    expect(otherDir.model.applyProviderSnapshot).not.toHaveBeenCalled();
  });

  it("waits for entries before applying anything", () => {
    h.entries.current = undefined;
    const { model } = setup(formState());
    expect(model.applyProviderSnapshot).not.toHaveBeenCalled();
  });

  it.each([
    ["the schedule targets an existing agent", { targetKind: "agent" }],
    ["no host is selected", { selectedServerId: null }],
    ["the working directory is blank", { workingDir: "   " }],
  ])("does not load providers when %s", (_label, patch) => {
    const { model } = setup(formState(patch as Partial<ScheduleFormState>));

    expect(h.useProvidersSnapshot).toHaveBeenCalledWith(
      (patch as { selectedServerId?: null }).selectedServerId === null ? null : "local",
      expect.objectContaining({ enabled: false }),
    );
    expect(model.applyProviderSnapshot).not.toHaveBeenCalled();
  });
});
