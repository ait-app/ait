import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import { findLinks } from "@/utils/text-links";
import { attachLinkHighlights, type LinkHighlights } from "./link-highlights.web";
import type { LinkTextInputProps } from "./link-text-input.types";

function asTextArea(node: unknown): HTMLTextAreaElement | null {
  if (typeof node !== "object" || node === null) return null;
  return "value" in node && "selectionStart" in node ? (node as HTMLTextAreaElement) : null;
}

/**
 * The composer's editor on web. It holds and shows the text as it is, every character of a URL
 * included, and marks each URL in link colour on a chip. Editing, the caret, undo and the
 * clipboard are the textarea's own.
 */
export const LinkTextInput = forwardRef<EditingTextInputHandle, LinkTextInputProps>(
  function LinkTextInputWeb({ marksLinks, linkColor, linkChipColor, ...props }, ref) {
    const inputRef = useRef<EditingTextInputHandle | null>(null);
    const [textArea, setTextArea] = useState<HTMLTextAreaElement | null>(null);
    const highlightsRef = useRef<LinkHighlights | null>(null);
    const colorsRef = useRef({ text: linkColor ?? "", chip: linkChipColor ?? "" });
    colorsRef.current = { text: linkColor ?? "", chip: linkChipColor ?? "" };

    const assignInput = useCallback((input: EditingTextInputHandle | null) => {
      inputRef.current = input;
      setTextArea(asTextArea(input?.getNativeRef()));
    }, []);

    /** Marks the URLs in what the textarea holds now. */
    const showLinks = useCallback(() => {
      const element = asTextArea(inputRef.current?.getNativeRef());
      if (element) highlightsRef.current?.show(element.value, findLinks(element.value));
    }, []);

    const marks = marksLinks && linkColor !== undefined && linkChipColor !== undefined;
    useEffect(() => {
      if (!textArea || !marks) return;
      const highlights = attachLinkHighlights(textArea, colorsRef.current);
      highlightsRef.current = highlights;
      showLinks();
      // An edit being composed changes the text before anyone is told, and the marks follow it.
      textArea.addEventListener("input", showLinks);
      return () => {
        textArea.removeEventListener("input", showLinks);
        highlightsRef.current = null;
        highlights.detach();
      };
    }, [textArea, marks, showLinks]);

    // A new theme or text size changes the textarea's style without changing its text or, always,
    // its size. Either one renders this editor again, and the layer draws the text, so it follows.
    useEffect(() => {
      highlightsRef.current?.refresh(colorsRef.current);
    });

    useImperativeHandle(
      ref,
      () => ({
        focus: () => inputRef.current?.focus(),
        blur: () => inputRef.current?.blur(),
        isFocused: () => inputRef.current?.isFocused() ?? false,
        getNativeRef: () => inputRef.current?.getNativeRef(),
        getText: () => inputRef.current?.getText() ?? "",
        replaceText: (text, selection) => {
          inputRef.current?.replaceText(text, selection);
          showLinks();
        },
        setSelection: (selection) => inputRef.current?.setSelection(selection),
        reset: () => {
          inputRef.current?.reset();
          showLinks();
        },
      }),
      [showLinks],
    );

    return <EditingTextInput {...props} ref={assignInput} />;
  },
);
