import { describe, expect, it } from "vitest";
import {
  AgentPermissionRequestPayloadSchema,
  AgentPermissionResponseMessageSchema,
  AgentSnapshotPayloadSchema,
  AgentTimelineItemPayloadSchema,
  WSOutboundMessageSchema,
} from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

const baseAgent = {
  id: "agent-1",
  provider: "antigravity",
  cwd: "/workspace",
  model: "orchestrator",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  lastUserMessageAt: null,
  status: "running",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
    supportsChildGuide: true,
    supportsChildStop: true,
    supportsDescendantControls: true,
  },
  currentModeId: "default",
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  title: null,
};

describe("orchestration runtimeInfo schema", () => {
  it("parses valid orchestration execution and readonly configuration while preserving extra keys", () => {
    const snapshot = {
      ...baseAgent,
      runtimeInfo: {
        provider: "antigravity",
        sessionId: "native-1",
        model: "orchestrator",
        extra: {
          promptSuggestion: "continue",
          customFlag: 123,
          orchestration: {
            execution: {
              id: "exec-1",
              role: "planner",
              model: { id: "gemini-4-neon", label: "Orchestrator (Neon)" },
              observedAt: "2026-12-01T08:00:00.000Z",
              state: "current",
            },
            configuration: {
              planner: { id: "gemini-4-neon", label: "Orchestrator (Neon)" },
              executor: {
                id: "gemini-4-hydrogen",
                label: "Gemini 4 Hydrogen (Orchestrator)",
              },
              access: "readonly",
            },
          },
        },
      },
    };
    const message = {
      type: "session",
      message: {
        type: "agent.get.response",
        payload: { requestId: "req-1", agent: snapshot, error: null },
      },
    };

    const parsed = AgentSnapshotPayloadSchema.parse(snapshot);
    expect(parsed.runtimeInfo?.extra?.orchestration).toEqual(
      snapshot.runtimeInfo.extra.orchestration,
    );
    expect(parsed.runtimeInfo?.extra?.promptSuggestion).toBe("continue");
    expect(parsed.runtimeInfo?.extra?.customFlag).toBe(123);
    expect(parsed.capabilities.supportsDescendantControls).toBe(true);
    expect(validateWSOutboundMessage(message)).toEqual({
      success: true,
      data: WSOutboundMessageSchema.parse(message),
    });
  });

  it("accepts orchestration without configuration or model label and unknown state", () => {
    const snapshot = {
      ...baseAgent,
      runtimeInfo: {
        provider: "antigravity",
        sessionId: "native-1",
        extra: {
          orchestration: {
            execution: {
              id: "exec-2",
              role: null,
              model: { id: "raw-model-id" },
              observedAt: "2026-12-01T08:01:00.000Z",
              state: "unknown",
            },
          },
        },
      },
    };
    const parsed = AgentSnapshotPayloadSchema.parse(snapshot);
    expect(parsed.runtimeInfo?.extra?.orchestration).toEqual({
      execution: {
        id: "exec-2",
        role: null,
        model: { id: "raw-model-id" },
        observedAt: "2026-12-01T08:01:00.000Z",
        state: "unknown",
      },
    });
  });

  it.each([
    {
      name: "invalid role",
      orchestration: {
        execution: {
          id: "exec-1",
          role: "worker",
          observedAt: "2026-12-01T08:00:00.000Z",
          state: "current",
        },
      },
    },
    {
      name: "invalid state",
      orchestration: {
        execution: {
          id: "exec-1",
          role: "planner",
          observedAt: "2026-12-01T08:00:00.000Z",
          state: "stale",
        },
      },
    },
    {
      name: "non-readonly configuration access",
      orchestration: {
        execution: {
          id: "exec-1",
          role: "planner",
          observedAt: "2026-12-01T08:00:00.000Z",
          state: "current",
        },
        configuration: {
          planner: { id: "gemini-4-neon" },
          access: "editable",
        },
      },
    },
    {
      name: "missing execution id",
      orchestration: {
        execution: {
          id: "",
          role: "executor",
          observedAt: "2026-12-01T08:00:00.000Z",
          state: "current",
        },
      },
    },
  ])("rejects malformed orchestration ($name)", ({ orchestration }) => {
    const message = {
      type: "session",
      message: {
        type: "agent.get.response",
        payload: {
          requestId: "req-bad",
          agent: {
            ...baseAgent,
            runtimeInfo: {
              provider: "antigravity",
              sessionId: "native-1",
              extra: { orchestration },
            },
          },
          error: null,
        },
      },
    };
    expect(WSOutboundMessageSchema.safeParse(message).success).toBe(false);
    expect(validateWSOutboundMessage(message).success).toBe(false);
  });
});

describe("orchestration notification metadata and child permission ownership", () => {
  it("preserves orchestration metadata and extra fields on notification timeline items", () => {
    const item = {
      type: "notification" as const,
      level: "info" as const,
      message: "Switched to executor phase",
      metadata: {
        orchestrationExecutionId: "exec-3",
        role: "executor" as const,
        model: { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Orchestrator)" },
        extraKey: true,
      },
    };
    expect(AgentTimelineItemPayloadSchema.parse(item)).toEqual(item);
  });

  it("accepts ownerAgentId and requestingAgentId on permission request and resolve messages", () => {
    const request = {
      id: "perm-1",
      provider: "antigravity",
      name: "run_command",
      kind: "tool" as const,
      title: "Run command",
      ownerAgentId: "root-agent",
      requestingAgentId: "child-agent",
    };
    expect(AgentPermissionRequestPayloadSchema.parse(request)).toEqual(request);

    const resolve = {
      type: "agent.permission.resolve.request" as const,
      agentId: "root-agent",
      requestingAgentId: "child-agent",
      requestId: "perm-1",
      response: { behavior: "allow" as const },
    };
    expect(AgentPermissionResponseMessageSchema.parse(resolve)).toEqual(resolve);
  });
});
