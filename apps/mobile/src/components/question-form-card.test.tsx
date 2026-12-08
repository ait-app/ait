// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingPermission } from "@/types/shared";
import { AgentPermissionRequestPayloadSchema } from "@ait/protocol/messages";
import { QuestionFormCard } from "./question-form-card";
import ompQuestion from "../../../../crates/provider/omp/tests/fixtures/omp_question.json";
import ompDialogs from "../../../../crates/provider/omp/tests/fixtures/omp_dialogs.json";
import { parseQuestionFormQuestions } from "./question-form-card-core";
import { i18n } from "@/i18n/i18next";

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span role="progressbar" />,
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    initialValue,
    onChangeText,
    accessibilityLabel,
    editable,
    multiline,
  }: {
    initialValue: string;
    onChangeText: (text: string) => void;
    accessibilityLabel: string;
    editable: boolean;
    multiline?: boolean;
  }) =>
    multiline ? (
      <textarea
        aria-label={accessibilityLabel}
        value={initialValue}
        disabled={!editable}
        onChange={(event) => onChangeText(event.target.value)}
      />
    ) : (
      <input
        aria-label={accessibilityLabel}
        value={initialValue}
        disabled={!editable}
        onChange={(event) => onChangeText(event.target.value)}
      />
    ),
}));

const permission: PendingPermission = {
  key: "agent-a:question-a",
  agentId: "agent-a",
  request: {
    id: "question-a",
    provider: "codex",
    name: "request_user_input",
    kind: "question",
    input: {
      questions: [
        {
          header: "Choice",
          question: "Choose a runtime",
          options: [{ label: "Rust" }, { label: "Python" }],
          allowOther: true,
        },
      ],
    },
  },
};

describe("question response recovery", () => {
  beforeEach(() => vi.stubGlobal("React", React));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(["dismiss", "submit"] as const)(
    "restores %s and preserves the answer after a failed attempt",
    (action) => {
      const onRespond = vi.fn();
      const ui = (isResponding: boolean) => (
        <QuestionFormCard
          permission={permission}
          onRespond={onRespond}
          isResponding={isResponding}
        />
      );
      const { rerender } = render(ui(false));
      fireEvent.change(screen.getByRole("textbox", { name: "Choose a runtime" }), {
        target: { value: "My existing answer" },
      });
      const button = screen.getByTestId(
        action === "dismiss" ? "question-form-dismiss" : "question-form-primary-action",
      );
      const label = button.textContent ?? "";
      expect(label).not.toBe("");
      fireEvent.click(button);
      expect(onRespond).toHaveBeenCalledOnce();
      rerender(ui(true));
      expect(screen.getByRole("progressbar")).toBeTruthy();
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.textContent).not.toContain(label);
      rerender(ui(false));
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(button.textContent).toContain(label);
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
      expect(
        (screen.getByRole("textbox", { name: "Choose a runtime" }) as HTMLInputElement).value,
      ).toBe("My existing answer");
      fireEvent.click(button);
      expect(onRespond).toHaveBeenCalledTimes(2);
    },
  );

  it("does not issue another dismissal while the response is pending", () => {
    const onRespond = vi.fn();
    render(<QuestionFormCard permission={permission} onRespond={onRespond} isResponding />);
    fireEvent.click(screen.getByTestId("question-form-dismiss"));
    expect(onRespond).not.toHaveBeenCalled();
  });
  it("shows the failed request inline while preserving answers for retry", () => {
    const onRespond = vi.fn();
    const { rerender } = render(
      <QuestionFormCard permission={permission} onRespond={onRespond} isResponding={false} />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Choose a runtime" }), {
      target: { value: "Keep my answer" },
    });
    rerender(
      <QuestionFormCard
        permission={permission}
        onRespond={onRespond}
        isResponding={false}
        responseError="Host disconnected"
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe("Host disconnected");
    fireEvent.click(screen.getByTestId("question-form-primary-action"));
    expect(onRespond).toHaveBeenCalledOnce();
    expect(
      (screen.getByRole("textbox", { name: "Choose a runtime" }) as HTMLInputElement).value,
    ).toBe("Keep my answer");
  });

  it("renders the OMP wire question and submits native answer keys and multiple choices", () => {
    const fixture = ompQuestion;
    const onRespond = vi.fn();
    render(
      <QuestionFormCard
        permission={{
          key: "agent:ask-1",
          agentId: "agent",
          request: AgentPermissionRequestPayloadSchema.parse(fixture.request),
        }}
        onRespond={onRespond}
        isResponding={false}
      />,
    );

    expect(screen.getByText("Which database?")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "A,B" }));
    expect(screen.getByText("Which features?")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Auth" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Search" }));
    fireEvent.click(screen.getByTestId("question-form-primary-action"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      ...fixture.response,
      updatedInput: { ...fixture.request.input, ...fixture.response.updatedInput },
    });
  });

  it.each(
    ompDialogs.filter((fixture) => ["select", "input", "editor"].includes(fixture.native.method)),
  )("renders OMP $name and returns the exact native answer", (fixture) => {
    const request = AgentPermissionRequestPayloadSchema.parse(fixture.request);
    const question = parseQuestionFormQuestions(request.input)![0];
    const answer = fixture.nativeResponse.value!;
    const onRespond = vi.fn();
    render(
      <QuestionFormCard
        permission={{ key: `agent:${request.id}`, agentId: "agent", request }}
        onRespond={onRespond}
        isResponding={false}
      />,
    );

    expect(screen.getByText(question.question)).toBeTruthy();
    if (fixture.native.method === "select") {
      fireEvent.click(screen.getByRole("radio", { name: answer }));
    } else {
      fireEvent.change(screen.getByRole("textbox", { name: question.question }), {
        target: { value: answer },
      });
    }
    fireEvent.click(screen.getByTestId("question-form-primary-action"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      ...fixture.response,
      updatedInput: { ...request.input, ...fixture.response.updatedInput },
    });
  });
  it("renders an OMP ask form as one card and returns every field under its answer key", () => {
    const fixture = ompDialogs.find((dialog) => dialog.native.method === "form")!;
    const request = AgentPermissionRequestPayloadSchema.parse(fixture.request);
    const onRespond = vi.fn();
    render(
      <QuestionFormCard
        permission={{ key: `agent:${request.id}`, agentId: "agent", request }}
        onRespond={onRespond}
        isResponding={false}
      />,
    );

    expect(screen.getByText("Set up the demo project.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Auth" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Search" }));
    fireEvent.click(screen.getByTestId("question-form-primary-action"));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByTestId("question-form-primary-action"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      ...fixture.response,
      updatedInput: { ...request.input, ...fixture.response.updatedInput },
    });
  });
  it("labels the question tabs in the active app language", async () => {
    const request = AgentPermissionRequestPayloadSchema.parse(ompQuestion.request);
    const permission = { key: "agent:ask-1", agentId: "agent", request };
    const { unmount } = render(
      <QuestionFormCard permission={permission} onRespond={vi.fn()} isResponding={false} />,
    );
    expect(screen.getByTestId("question-form-question-nav-2").getAttribute("aria-label")).toBe(
      "Question 2 of 2",
    );
    unmount();

    await i18n.changeLanguage("fr");
    try {
      render(<QuestionFormCard permission={permission} onRespond={vi.fn()} isResponding={false} />);
      expect(screen.getByTestId("question-form-question-nav-2").getAttribute("aria-label")).toBe(
        "Question 2 sur 2",
      );
    } finally {
      await i18n.changeLanguage("en");
    }
  });
  it("shows a MiniMax Code questionnaire step in full and answers it under its header", () => {
    // One question per native step, as the minimax-code adapter projects `ask_user`.
    const request = AgentPermissionRequestPayloadSchema.parse({
      id: "question-minimax",
      provider: "minimax-code",
      name: "question",
      kind: "question",
      title: "Project setup",
      input: {
        questions: [
          {
            id: "storage",
            header: "Storage",
            question: "Which database should it use?",
            description: "Used by every new service.",
            options: [
              { label: "Postgres", description: "Runs as a server" },
              { label: "SQLite", description: "Single file" },
            ],
            multiSelect: false,
            allowOther: true,
            allowEmpty: false,
            otherKey: "storage__other",
          },
          {
            id: "language",
            header: "Language",
            question: "Which language do you prefer?",
            description: null,
            options: [{ label: "Rust" }, { label: "Go" }],
            multiSelect: false,
            allowOther: true,
            allowEmpty: false,
            otherKey: "language__other",
          },
        ],
      },
      metadata: { toolCallId: "call-ask" },
    });
    const onRespond = vi.fn();
    render(
      <QuestionFormCard
        permission={{ key: "agent:question-minimax", agentId: "agent", request }}
        onRespond={onRespond}
        isResponding={false}
      />,
    );

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Storage",
      "Language",
    ]);
    expect(screen.getByTestId("question-form-current-description").textContent).toBe(
      "Used by every new service.",
    );
    expect(screen.getByText("Runs as a server")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Which database should it use?" })).toBeTruthy();
    fireEvent.click(screen.getByText("Postgres"));
    expect(screen.getByTestId("question-form-current-question").textContent).toBe(
      "Which language do you prefer?",
    );
    expect(screen.queryByTestId("question-form-current-description")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Which language do you prefer?" }), {
      target: { value: "Zig" },
    });
    fireEvent.click(screen.getByTestId("question-form-primary-action"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      behavior: "allow",
      updatedInput: { ...request.input, answers: { Storage: "Postgres", Language: "Zig" } },
    });
  });
});

describe("question form navigation and choices", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.stubGlobal("React", React);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function withQuestions(questions: unknown[]): PendingPermission {
    return { ...permission, request: { ...permission.request, input: { questions } } };
  }

  const twoQuestions = withQuestions([
    {
      header: "Runtime",
      question: "Choose a runtime",
      options: [{ label: "Rust" }, { label: "Python" }],
      allowOther: true,
    },
    {
      header: "Targets",
      question: "Pick targets",
      options: [{ label: "Linux" }, { label: "macOS" }],
      multiSelect: true,
    },
  ]);

  function current(): string | null {
    return screen.getByTestId("question-form-current-question").textContent;
  }

  it("toggles choices, steps through questions and submits every answer", () => {
    const onRespond = vi.fn();
    render(
      <QuestionFormCard permission={twoQuestions} onRespond={onRespond} isResponding={false} />,
    );
    const primary = () => screen.getByTestId("question-form-primary-action");

    // Next does nothing until the question is answered.
    fireEvent.click(primary());
    expect(current()).toBe("Choose a runtime");

    // A single choice moves on to the next question; pressing it again takes it back.
    fireEvent.click(screen.getByRole("radio", { name: "Rust" }));
    expect(current()).toBe("Pick targets");
    fireEvent.click(screen.getByTestId("question-form-question-nav-1"));
    fireEvent.click(screen.getByRole("radio", { name: "Rust" }));
    expect(current()).toBe("Choose a runtime");
    expect(screen.getByRole("radio", { name: "Rust" }).getAttribute("aria-checked")).toBe("false");

    // Typing an answer of its own clears the choice, and Next then moves on.
    fireEvent.click(screen.getByRole("radio", { name: "Python" }));
    fireEvent.click(screen.getByTestId("question-form-question-nav-1"));
    fireEvent.change(screen.getByRole("textbox", { name: "Choose a runtime" }), {
      target: { value: "Zig" },
    });
    expect(screen.getByRole("radio", { name: "Python" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(primary());
    expect(current()).toBe("Pick targets");

    // Multi-select toggles each option on its own.
    fireEvent.click(screen.getByRole("checkbox", { name: "Linux" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "macOS" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Linux" }));
    fireEvent.click(primary());

    expect(onRespond).toHaveBeenCalledOnce();
    const response = onRespond.mock.calls[0]?.[0] as {
      behavior: string;
      updatedInput: { answers: Record<string, unknown> };
    };
    expect(response.behavior).toBe("allow");
    expect(JSON.stringify(response.updatedInput.answers)).toContain("Zig");
    expect(JSON.stringify(response.updatedInput.answers)).toContain("macOS");
    expect(JSON.stringify(response.updatedInput.answers)).not.toContain("Linux");
  });

  it("answers an optional free-text form with what it holds when dismissed", () => {
    const onRespond = vi.fn();
    render(
      <QuestionFormCard
        permission={withQuestions([
          { header: "Notes", question: "Anything else?", options: [], allowEmpty: true },
        ])}
        onRespond={onRespond}
        isResponding={false}
      />,
    );

    fireEvent.click(screen.getByTestId("question-form-dismiss"));

    expect(onRespond).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ behavior: "allow" }),
    );
  });

  it("renders nothing for a request without questions", () => {
    render(
      <QuestionFormCard permission={withQuestions([])} onRespond={vi.fn()} isResponding={false} />,
    );

    expect(screen.queryByTestId("question-form-card")).toBeNull();
  });
});
