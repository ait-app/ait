import { describe, expect, it } from "vitest";
import { resolveWorkspaceRecoveryModel } from "./model";

describe("resolveWorkspaceRecoveryModel", () => {
  it("keeps newer recovery actions visible but non-actionable", () => {
    expect(
      resolveWorkspaceRecoveryModel({
        enabled: true,
        connected: true,
        hasClient: true,
        hasServerInfo: true,
        supportsRecovery: true,
        inspection: {
          pending: false,
          error: null,
          data: {
            kind: "recoverable",
            workspaceId: "workspace-1",
            workspaceName: "Feature branch",
            action: "repair_from_snapshot",
            branch: "feature",
          },
        },
        restore: { pending: false, error: null },
      }),
    ).toEqual({
      kind: "unsupportedAction",
      action: "repair_from_snapshot",
    });
  });

  it("keeps checking when a settled inspection has not produced an answer", () => {
    expect(
      resolveWorkspaceRecoveryModel({
        enabled: true,
        connected: true,
        hasClient: true,
        hasServerInfo: true,
        supportsRecovery: true,
        inspection: { pending: false, error: null, data: undefined },
        restore: { pending: false, error: null },
      }),
    ).toEqual({ kind: "checking" });
  });

  it("keeps showing an in-flight restore even if the host drops mid-way", () => {
    const recovery = {
      kind: "recoverable" as const,
      workspaceId: "workspace-1",
      workspaceName: "Feature branch",
      action: "unarchive",
      branch: "feature",
    };
    expect(
      resolveWorkspaceRecoveryModel({
        enabled: true,
        connected: false,
        hasClient: false,
        hasServerInfo: true,
        supportsRecovery: true,
        inspection: { pending: false, error: null, data: recovery },
        restore: { pending: true, error: "stale error" },
      }),
    ).toEqual({ kind: "recoverable", recovery, phase: "restoring", error: null });
  });
});
