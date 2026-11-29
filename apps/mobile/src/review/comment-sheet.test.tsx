// @vitest-environment jsdom
import React from "react";
import { cleanup, configure, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ReviewCommentSheet } from "./comment-sheet";
import type { InlineReviewActions, InlineReviewEditorState } from "./geometry";

configure({ defaultHidden: true });

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    footer,
    onClose,
    testID,
  }: {
    children: React.ReactNode;
    header: { title: string; subtitle: React.ReactNode };
    footer: React.ReactNode;
    onClose: () => void;
    testID: string;
  }) => (
    <div role="dialog" aria-label={header.title} data-testid={testID}>
      <div data-testid="sheet-subtitle">{header.subtitle}</div>
      <button type="button" onClick={onClose}>
        dismiss sheet
      </button>
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  FormTextInput: ({
    accessibilityLabel,
    placeholder,
    initialValue,
    onChangeText,
  }: {
    accessibilityLabel: string;
    placeholder: string;
    initialValue: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      defaultValue={initialValue}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

function editor(patch: Partial<InlineReviewEditorState> = {}): InlineReviewEditorState {
  return {
    target: {
      key: "src/app.ts:new:12",
      filePath: "src/app.ts",
      side: "new",
      lineNumber: 12,
    } as InlineReviewEditorState["target"],
    commentId: null,
    body: "",
    ...patch,
  };
}

function setup(state: InlineReviewEditorState | null, enabled?: boolean) {
  const reviewActions = {
    onSaveEditor: vi.fn(),
    onCancelEditor: vi.fn(),
  } as unknown as InlineReviewActions & {
    onSaveEditor: ReturnType<typeof vi.fn>;
    onCancelEditor: ReturnType<typeof vi.fn>;
  };
  const onChangeBody = vi.fn();
  const view = render(
    <ReviewCommentSheet
      enabled={enabled}
      editor={state}
      reviewActions={reviewActions}
      onChangeBody={onChangeBody}
    />,
  );
  return { ...view, reviewActions, onChangeBody };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

describe("ReviewCommentSheet", () => {
  it("stays closed without an editor or when the sheet presentation is disabled", () => {
    expect(setup(null).queryByTestId("review-comment-sheet")).toBeNull();
    cleanup();
    expect(setup(editor(), false).queryByTestId("review-comment-sheet")).toBeNull();
  });

  it("names the commented line and blocks saving an empty comment", () => {
    const { getByTestId, getByLabelText, reviewActions } = setup(editor({ body: "   " }));

    expect(getByTestId("review-comment-sheet").getAttribute("aria-label")).toBe("Review comment");
    expect(getByTestId("sheet-subtitle").textContent).toBe("src/app.ts · +12");
    const save = getByLabelText("Save review comment");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(reviewActions.onSaveEditor).not.toHaveBeenCalled();
  });

  it("marks a comment on the removed side of the diff", () => {
    const state = editor();
    const { getByTestId } = setup({
      ...state,
      target: { ...state.target, side: "old", lineNumber: 7 },
    });
    expect(getByTestId("sheet-subtitle").textContent).toBe("src/app.ts · −7");
  });

  it("reports edits and saves the current body", () => {
    const { getByLabelText, getByPlaceholderText, onChangeBody, reviewActions } = setup(
      editor({ commentId: "c1", body: "Rename this" }),
    );

    const input = getByPlaceholderText("Leave a comment") as HTMLTextAreaElement;
    expect(input.getAttribute("aria-label")).toBe("Review comment");
    expect(input.value).toBe("Rename this");
    fireEvent.change(input, { target: { value: "Rename this helper" } });
    expect(onChangeBody).toHaveBeenCalledExactlyOnceWith("Rename this helper");

    fireEvent.click(getByLabelText("Save review comment"));
    expect(reviewActions.onSaveEditor).toHaveBeenCalledExactlyOnceWith("Rename this");
  });

  it("cancels from the footer and when the sheet is dismissed", () => {
    const { getByLabelText, getByText, reviewActions } = setup(editor({ body: "draft" }));

    fireEvent.click(getByLabelText("Cancel review comment"));
    expect(reviewActions.onCancelEditor).toHaveBeenCalledTimes(1);
    fireEvent.click(getByText("dismiss sheet"));
    expect(reviewActions.onCancelEditor).toHaveBeenCalledTimes(2);
  });
});
