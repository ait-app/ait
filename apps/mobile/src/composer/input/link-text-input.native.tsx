import React, { forwardRef } from "react";
import { EditingTextInput } from "@/components/ui/text-input";
import type { LinkTextInputHandle, LinkTextInputProps } from "./link-text-input.types";

/**
 * The native input shows the full text. Its copy and undo cannot be routed through the full text,
 * so a collapsed URL would leave the editor as its short form.
 */
export const LinkTextInput = forwardRef<LinkTextInputHandle, LinkTextInputProps>(
  function LinkTextInputNative({ collapseLongUrls: _, linkChipColor: __, ...props }, ref) {
    return <EditingTextInput {...props} ref={ref} />;
  },
);

export function composerDisplayText(text: string): string {
  return text;
}
