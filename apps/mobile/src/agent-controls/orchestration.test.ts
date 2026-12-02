import { describe, expect, it } from "vitest";
import type { AgentOrchestrationRuntimeInfo } from "@ait/protocol/agent-types";
import {
  buildOrchestrationConfigRows,
  buildOrchestrationDetailLines,
  formatOrchestrationNotificationMessage,
  formatOrchestrationPhaseFact,
  hasOrchestrationFacts,
  isOrchestrationNotificationMetadata,
  isSelectedAgyOrchestratorConfig,
} from "./orchestration";

const t = (key: string, values?: Record<string, unknown>) => {
  switch (key) {
    case "agentControls.orchestration.planningPhase":
      return "Planning phase";
    case "agentControls.orchestration.executionPhase":
      return "Execution phase";
    case "agentControls.orchestration.phaseUnknown":
      return "Phase unknown";
    case "agentControls.orchestration.phaseWithModel":
      return `${values?.phase} · ${values?.model}`;
    case "agentControls.orchestration.handoffToExecution":
      return "Switched to execution";
    case "agentControls.orchestration.handoffToExecutionWithModel":
      return `Switched to execution · ${values?.model}`;
    case "agentControls.orchestration.handoffToPlanning":
      return "Returned to planning";
    case "agentControls.orchestration.handoffToPlanningWithModel":
      return `Returned to planning · ${values?.model}`;
    case "agentControls.orchestration.handoffGroupSummary":
      return `Phase handoffs (${values?.count}) · ${values?.latest}`;
    case "agentControls.orchestration.plannerModel":
      return "Planning model";
    case "agentControls.orchestration.executorModel":
      return "Execution model";
    case "agentControls.orchestration.configuredInProvider":
      return "Set by AGY";
    case "agentControls.orchestration.modelIdDetail":
      return `Model ID: ${values?.id}`;
    case "agentControls.orchestration.roleModelDetail":
      return `${values?.role}: ${values?.model}`;
    default:
      return key;
  }
};

describe("orchestration presentation helpers", () => {
  it("ignores ordinary single-model runtime facts with role=null and no configuration", () => {
    const singleModel: AgentOrchestrationRuntimeInfo = {
      execution: {
        id: "exec-1",
        role: null,
        model: { id: "gemini-4-neon", label: "Gemini 4 Neon" },
        observedAt: "2026-12-01T08:00:00.000Z",
        state: "current",
      },
    };
    expect(hasOrchestrationFacts(singleModel)).toBe(false);
    expect(
      formatOrchestrationPhaseFact(singleModel, t, {
        selection: { provider: "antigravity", configuredModelId: "gemini-4-neon" },
      }),
    ).toBeNull();
    expect(buildOrchestrationDetailLines(singleModel, t)).toEqual([]);
  });

  it("shows Phase unknown when an explicit AGY Orchestrator model ID is selected without observation", () => {
    expect(
      isSelectedAgyOrchestratorConfig({
        provider: "antigravity",
        configuredModelId: "gemini-pro-orchestrator-neon",
      }),
    ).toBe(true);
    expect(
      isSelectedAgyOrchestratorConfig({
        provider: "antigravity",
        configuredModelId: "gemini-pro-orchestrator",
      }),
    ).toBe(true);
    expect(
      isSelectedAgyOrchestratorConfig({
        provider: "antigravity",
        configuredModelId: "gemini-pro-orchestrator-argon",
      }),
    ).toBe(true);
    // Never guess from arbitrary substrings or non-AGY providers.
    expect(
      isSelectedAgyOrchestratorConfig({
        provider: "antigravity",
        configuredModelId: "custom-orchestrator-v2",
      }),
    ).toBe(false);
    expect(
      isSelectedAgyOrchestratorConfig({
        provider: "claude",
        configuredModelId: "gemini-pro-orchestrator-neon",
      }),
    ).toBe(false);

    expect(
      formatOrchestrationPhaseFact(null, t, {
        selection: { provider: "antigravity", configuredModelId: "gemini-pro-orchestrator-neon" },
      }),
    ).toBe("Phase unknown");
    expect(
      formatOrchestrationPhaseFact(null, t, {
        selection: { provider: "antigravity", configuredModelId: "gemini-4-neon" },
      }),
    ).toBeNull();
  });

  it("shows verified phase and native label, and hides raw model ID on main surfaces when label is absent", () => {
    const withLabel: AgentOrchestrationRuntimeInfo = {
      execution: {
        id: "exec-1",
        role: "planner",
        model: { id: "MODEL_NEON_RAW", label: "Orchestrator (Neon)" },
        observedAt: "2026-12-01T08:00:00.000Z",
        state: "current",
      },
      configuration: {
        planner: { id: "MODEL_NEON_RAW", label: "Orchestrator (Neon)" },
        executor: { id: "MODEL_HYDROGEN_RAW", label: "Gemini 4 Hydrogen (Orchestrator)" },
        access: "readonly",
      },
    };
    expect(formatOrchestrationPhaseFact(withLabel, t)).toBe("Planning phase · Orchestrator (Neon)");

    const withoutLabel: AgentOrchestrationRuntimeInfo = {
      execution: {
        id: "exec-2",
        role: "executor",
        model: { id: "MODEL_HYDROGEN_RAW" },
        observedAt: "2026-12-01T08:01:00.000Z",
        state: "current",
      },
      configuration: {
        planner: { id: "MODEL_NEON_RAW" },
        executor: { id: "MODEL_HYDROGEN_RAW" },
        access: "readonly",
      },
    };
    expect(formatOrchestrationPhaseFact(withoutLabel, t)).toBe("Execution phase");
    expect(formatOrchestrationPhaseFact(withoutLabel, t)).not.toContain("MODEL_HYDROGEN_RAW");

    // Raw model IDs appear only in accessible details.
    const details = buildOrchestrationDetailLines(withoutLabel, t);
    expect(details.map((line) => line.text)).toEqual([
      "Execution phase",
      "Model ID: MODEL_HYDROGEN_RAW",
      "Planning model: MODEL_NEON_RAW",
      "Execution model: MODEL_HYDROGEN_RAW",
    ]);
  });

  it("shows Phase unknown when state is unknown or disconnected under an orchestrated session", () => {
    const unknown: AgentOrchestrationRuntimeInfo = {
      execution: {
        id: "exec-1",
        role: null,
        observedAt: "2026-12-01T08:02:00.000Z",
        state: "unknown",
      },
      configuration: {
        planner: { id: "MODEL_NEON_RAW", label: "Orchestrator (Neon)" },
        access: "readonly",
      },
    };
    expect(formatOrchestrationPhaseFact(unknown, t)).toBe("Phase unknown");

    const current: AgentOrchestrationRuntimeInfo = {
      ...unknown,
      execution: {
        id: "exec-1",
        role: "planner",
        model: { id: "MODEL_NEON_RAW", label: "Orchestrator (Neon)" },
        observedAt: "2026-12-01T08:02:00.000Z",
        state: "current",
      },
    };
    expect(formatOrchestrationPhaseFact(current, t, { disconnected: true })).toBe("Phase unknown");
  });

  it("never guesses configuration rows when configuration is absent, and hides raw IDs in menu", () => {
    expect(buildOrchestrationConfigRows(undefined, t)).toEqual([]);
    expect(
      buildOrchestrationConfigRows(
        {
          planner: { id: "MODEL_NEON_RAW", label: "Orchestrator (Neon)" },
          executor: { id: "MODEL_HYDROGEN_RAW" },
          access: "readonly",
        },
        t,
      ),
    ).toEqual([
      { role: "planner", label: "Planning model", value: "Orchestrator (Neon)" },
      { role: "executor", label: "Execution model", value: "Set by AGY" },
    ]);
  });

  it("formats orchestration handoff notifications only when orchestrationExecutionId is present", () => {
    expect(
      formatOrchestrationNotificationMessage(
        "raw fallback",
        {
          orchestrationExecutionId: "exec-1",
          role: "executor",
          model: { id: "MODEL_HYDROGEN_RAW", label: "Gemini 4 Hydrogen (Orchestrator)" },
        },
        t,
      ),
    ).toBe("Switched to execution · Gemini 4 Hydrogen (Orchestrator)");
    expect(
      formatOrchestrationNotificationMessage(
        "raw fallback",
        {
          orchestrationExecutionId: "exec-2",
          role: "planner",
          model: { id: "MODEL_NEON_RAW" },
        },
        t,
      ),
    ).toBe("Returned to planning");
    // Ordinary notification carrying a role without orchestrationExecutionId stays untouched.
    expect(isOrchestrationNotificationMetadata({ role: "planner" })).toBe(false);
    expect(formatOrchestrationNotificationMessage("Regular notice", { role: "planner" }, t)).toBe(
      "Regular notice",
    );
    expect(formatOrchestrationNotificationMessage("Regular notice", undefined, t)).toBe(
      "Regular notice",
    );
  });
});
