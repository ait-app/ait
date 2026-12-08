import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { NativeSyntheticEvent, TextInputSelectionChangeEventData } from "react-native";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { getShortcutOs } from "@/utils/shortcut-platform";
import {
  applyDisplayChange,
  collapseLongUrls,
  findDisplayLinks,
  toDisplaySelection,
  toTextSelection,
  type CollapsedText,
  type TextSelection,
} from "./collapsed-links";
import {
  clearEditHistory,
  createEditHistory,
  recordEdit,
  redoEdit,
  undoEdit,
  type EditState,
} from "./edit-history";
import { attachLinkHighlights, type LinkHighlights } from "./link-highlights.web";
import type { LinkTextInputHandle, LinkTextInputProps } from "./link-text-input.types";

function asTextArea(node: unknown): HTMLTextAreaElement | null {
  if (typeof node !== "object" || node === null) return null;
  return "value" in node && "selectionStart" in node ? (node as HTMLTextAreaElement) : null;
}

function showInFull(text: string): CollapsedText {
  return { text, display: text, hidden: [] };
}

function endOf(text: string): TextSelection {
  return { start: text.length, end: text.length };
}

/** Cmd+Z and Cmd+Shift+Z on macOS, where Ctrl+Y pastes; Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y elsewhere. */
function resolveHistoryKey(event: KeyboardEvent): "undo" | "redo" | null {
  const mac = getShortcutOs() === "mac";
  const held = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!held || event.isComposing || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" && !mac && !event.shiftKey ? "redo" : null;
}

function resolveHistoryInput(event: Event): "undo" | "redo" | null {
  const inputType = "inputType" in event ? event.inputType : null;
  if (inputType === "historyUndo") return "undo";
  return inputType === "historyRedo" ? "redo" : null;
}

/**
 * The composer's editor on web. It shows long URLs collapsed, marks every URL with a chip, and
 * speaks the full text to its owner: text, selections and edits cross this boundary in full-text
 * offsets.
 *
 * The browser's own undo and clipboard work on what the textarea holds, which would bring a
 * collapsed URL back, or hand it to another app, as its short form. Undo, redo, copy, cut and
 * drag therefore go through the full text here.
 */
export const LinkTextInput = forwardRef<LinkTextInputHandle, LinkTextInputProps>(
  function LinkTextInputWeb(
    {
      collapseLongUrls: collapses,
      linkChipColor,
      initialValue = "",
      onChangeText,
      onSelectionChange,
      ...props
    },
    ref,
  ) {
    const inputRef = useRef<EditingTextInputHandle | null>(null);
    const [textArea, setTextArea] = useState<HTMLTextAreaElement | null>(null);
    const [collapse] = useState(() => (collapses ? collapseLongUrls : showInFull));
    const [initialView] = useState(() => collapse(initialValue));
    // What the textarea holds, which is ahead of `publishedRef` while an edit is being composed.
    const viewRef = useRef<CollapsedText>(initialView);
    // The text and caret the owner was last told about.
    const publishedRef = useRef<EditState>({ text: initialValue, selection: endOf(initialValue) });
    const historyRef = useRef(createEditHistory());
    const highlightsRef = useRef<LinkHighlights | null>(null);
    const linkChipColorRef = useRef(linkChipColor);
    linkChipColorRef.current = linkChipColor;
    const onChangeTextRef = useRef(onChangeText);
    onChangeTextRef.current = onChangeText;

    const assignInput = useCallback((input: EditingTextInputHandle | null) => {
      inputRef.current = input;
      setTextArea(asTextArea(input?.getNativeRef()));
    }, []);

    /** Brings the view up to what the textarea holds, which is `display`. */
    const follow = useCallback((display: string): CollapsedText => {
      const element = asTextArea(inputRef.current?.getNativeRef());
      const caret =
        element && element.selectionStart === element.selectionEnd
          ? (element.selectionStart ?? undefined)
          : undefined;
      viewRef.current = applyDisplayChange(viewRef.current, display, caret);
      return viewRef.current;
    }, []);

    const readView = useCallback((): CollapsedText => {
      const element = asTextArea(inputRef.current?.getNativeRef());
      return element ? follow(element.value) : viewRef.current;
    }, [follow]);

    const readSelection = useCallback((view: CollapsedText): TextSelection => {
      const element = asTextArea(inputRef.current?.getNativeRef());
      const start = element?.selectionStart;
      if (start === null || start === undefined) return publishedRef.current.selection;
      return toTextSelection(view, { start, end: element?.selectionEnd ?? start });
    }, []);

    /** Marks the URLs in what the textarea holds now. */
    const showLinks = useCallback(() => {
      const highlights = highlightsRef.current;
      if (!highlights) return;
      const view = readView();
      highlights.show(view.display, findDisplayLinks(view));
    }, [readView]);

    const showState = useCallback(
      (state: EditState) => {
        const view = collapse(state.text);
        viewRef.current = view;
        publishedRef.current = state;
        inputRef.current?.replaceText(view.display, toDisplaySelection(view, state.selection));
        showLinks();
      },
      [collapse, showLinks],
    );

    const handleChangeText = useCallback(
      (display: string) => {
        const view = follow(display);
        const state = { text: view.text, selection: readSelection(view) };
        recordEdit(historyRef.current, publishedRef.current, state);
        if (collapse(view.text).display === display) {
          publishedRef.current = state;
          showLinks();
        } else {
          showState(state);
        }
        onChangeTextRef.current?.(state.text);
      },
      [collapse, follow, readSelection, showLinks, showState],
    );

    const handleSelectionChange = useCallback(
      (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
        const view = readView();
        const selection = toTextSelection(view, event.nativeEvent.selection);
        // While an edit is being composed the caret belongs to text the owner has not seen.
        if (view.text === publishedRef.current.text) {
          publishedRef.current = { text: view.text, selection };
        }
        onSelectionChange?.({ ...event, nativeEvent: { ...event.nativeEvent, selection } });
      },
      [onSelectionChange, readView],
    );

    // Only a collapsing editor holds prose; one that shows every character holds argv.
    const marksLinks = collapses && linkChipColor !== undefined;
    useEffect(() => {
      if (!textArea || !marksLinks) return;
      const highlights = attachLinkHighlights(textArea, linkChipColorRef.current ?? "");
      highlightsRef.current = highlights;
      showLinks();
      // An edit being composed changes the text before anyone is told, and the chips follow it.
      textArea.addEventListener("input", showLinks);
      return () => {
        textArea.removeEventListener("input", showLinks);
        highlightsRef.current = null;
        highlights.detach();
      };
    }, [textArea, marksLinks, showLinks]);

    useEffect(() => {
      if (linkChipColor !== undefined) highlightsRef.current?.setColor(linkChipColor);
    }, [linkChipColor]);

    useEffect(() => {
      if (!textArea) return;

      const travel = (direction: "undo" | "redo", current: EditState): boolean => {
        const step = direction === "undo" ? undoEdit : redoEdit;
        const state = step(historyRef.current, current);
        if (!state) return false;
        showState(state);
        onChangeTextRef.current?.(state.text);
        return true;
      };
      const readCurrent = (): EditState => {
        const view = readView();
        return { text: view.text, selection: readSelection(view) };
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        const direction = resolveHistoryKey(event);
        if (!direction) return;
        event.preventDefault();
        travel(direction, readCurrent());
      };
      // A menu's Undo and Redo reach the textarea as input, not as a key.
      const handleBeforeInput = (event: InputEvent) => {
        const direction = resolveHistoryInput(event);
        if (!direction) return;
        event.preventDefault();
        travel(direction, readCurrent());
      };
      // Where the browser's history ran anyway, its result is replaced before anyone reads it.
      const handleInput = (event: Event) => {
        const direction = resolveHistoryInput(event);
        if (!direction) return;
        const current = { text: viewRef.current.text, selection: publishedRef.current.selection };
        if (!travel(direction, current)) showState(current);
      };

      /** The full text of a selection that has a collapsed URL in it; otherwise the browser's is right. */
      const selectedFullText = (): string | null => {
        const view = readView();
        const { selectionStart: start, selectionEnd: end } = textArea;
        if (!view.hidden.some((item) => item.index >= start && item.index < end)) return null;
        const selection = toTextSelection(view, { start, end });
        return view.text.slice(selection.start, selection.end);
      };
      const handleCopy = (event: ClipboardEvent) => {
        const text = selectedFullText();
        if (text === null || !event.clipboardData) return;
        event.clipboardData.setData("text/plain", text);
        event.preventDefault();
      };
      const handleCut = (event: ClipboardEvent) => {
        const text = selectedFullText();
        if (text === null || !event.clipboardData) return;
        event.clipboardData.setData("text/plain", text);
        event.preventDefault();
        if (textArea.readOnly || textArea.disabled) return;
        const { selectionStart: start, selectionEnd: end, value } = textArea;
        const display = value.slice(0, start) + value.slice(end);
        inputRef.current?.replaceText(display, { start, end: start });
        handleChangeText(display);
      };
      const handleDragStart = (event: DragEvent) => {
        const text = selectedFullText();
        if (text !== null) event.dataTransfer?.setData("text/plain", text);
      };

      textArea.addEventListener("keydown", handleKeyDown);
      textArea.addEventListener("beforeinput", handleBeforeInput);
      textArea.addEventListener("input", handleInput);
      textArea.addEventListener("copy", handleCopy);
      textArea.addEventListener("cut", handleCut);
      textArea.addEventListener("dragstart", handleDragStart);
      return () => {
        textArea.removeEventListener("keydown", handleKeyDown);
        textArea.removeEventListener("beforeinput", handleBeforeInput);
        textArea.removeEventListener("input", handleInput);
        textArea.removeEventListener("copy", handleCopy);
        textArea.removeEventListener("cut", handleCut);
        textArea.removeEventListener("dragstart", handleDragStart);
      };
    }, [textArea, handleChangeText, readSelection, readView, showState]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => inputRef.current?.focus(),
        blur: () => inputRef.current?.blur(),
        isFocused: () => inputRef.current?.isFocused() ?? false,
        getNativeRef: () => inputRef.current?.getNativeRef(),
        getText: () => {
          const display = inputRef.current?.getText();
          return display === undefined ? viewRef.current.text : follow(display).text;
        },
        getSnapshot: () => {
          const view = readView();
          return { text: view.text, selection: readSelection(view) };
        },
        replaceText: (text, selection) => {
          clearEditHistory(historyRef.current);
          const view = collapse(text);
          viewRef.current = view;
          publishedRef.current = { text, selection: selection ?? endOf(text) };
          inputRef.current?.replaceText(
            view.display,
            selection ? toDisplaySelection(view, selection) : undefined,
          );
          showLinks();
        },
        setSelection: (selection) => {
          publishedRef.current = { text: publishedRef.current.text, selection };
          inputRef.current?.setSelection(toDisplaySelection(readView(), selection));
        },
        reset: () => {
          clearEditHistory(historyRef.current);
          viewRef.current = showInFull("");
          publishedRef.current = { text: "", selection: endOf("") };
          inputRef.current?.reset();
          showLinks();
        },
      }),
      [collapse, follow, readSelection, readView, showLinks],
    );

    return (
      <EditingTextInput
        {...props}
        ref={assignInput}
        initialValue={initialView.display}
        onChangeText={handleChangeText}
        onSelectionChange={handleSelectionChange}
      />
    );
  },
);

export function composerDisplayText(text: string): string {
  return collapseLongUrls(text).display;
}
