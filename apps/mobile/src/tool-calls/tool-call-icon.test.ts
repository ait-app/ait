import type { ToolCallDetail } from "@ait/protocol/agent-types";
import {
  Bot,
  Brain,
  Eye,
  MicVocal,
  Pencil,
  Search,
  Sparkles,
  SquareTerminal,
  Wrench,
} from "lucide-react-native";
import { describe, expect, it, vi } from "vitest";
import { AitLogo } from "@/components/icons/ait-logo";
import { resolveToolCallIcon } from "./tool-call-icon";

// The shared lucide stub exports one component for every icon, which would make every
// expectation below pass for any icon. Each icon used here gets its own identity.
vi.mock("lucide-react-native", () => {
  const icon = (name: string) => Object.assign(() => null, { displayName: name });
  return {
    Bot: icon("Bot"),
    Brain: icon("Brain"),
    Eye: icon("Eye"),
    MicVocal: icon("MicVocal"),
    Pencil: icon("Pencil"),
    Search: icon("Search"),
    Sparkles: icon("Sparkles"),
    SquareTerminal: icon("SquareTerminal"),
    Wrench: icon("Wrench"),
  };
});
vi.mock("@/components/icons/ait-logo", () => ({ AitLogo: () => null }));

function detail(value: Record<string, unknown>): ToolCallDetail {
  return value as unknown as ToolCallDetail;
}

describe("resolveToolCallIcon", () => {
  it.each([
    ["a shell command", detail({ type: "shell", command: "ls" }), SquareTerminal],
    ["a file read", detail({ type: "read", filePath: "a.ts" }), Eye],
    ["a file edit", detail({ type: "edit", filePath: "a.ts" }), Pencil],
    ["a file write", detail({ type: "write", filePath: "a.ts" }), Pencil],
    ["a search", detail({ type: "search", query: "x" }), Search],
    ["a sub-agent", detail({ type: "sub_agent" }), Bot],
    ["a plan", detail({ type: "plan" }), Brain],
    ["an unrecognised call", detail({ type: "unknown", input: null, output: null }), Wrench],
  ])("draws %s with its own icon", (_label, callDetail, icon) => {
    expect(resolveToolCallIcon("provider_tool", callDetail)).toBe(icon);
  });

  it("uses the icon a plain-text call asks for", () => {
    expect(
      resolveToolCallIcon("note", detail({ type: "plain_text", text: "hi", icon: "sparkles" })),
    ).toBe(Sparkles);
  });

  it("recognises thinking, speech, tasks and the daemon's own tools by name", () => {
    expect(resolveToolCallIcon("thinking")).toBe(Brain);
    expect(resolveToolCallIcon("speak")).toBe(MicVocal);
    expect(resolveToolCallIcon("Task")).toBe(Bot);
    expect(resolveToolCallIcon("mcp__ait__agent_get")).toBe(AitLogo);
  });

  it("falls back to a wrench for a call it knows nothing about", () => {
    expect(resolveToolCallIcon("mystery")).toBe(Wrench);
  });
});
