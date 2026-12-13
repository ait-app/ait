import React, { forwardRef } from "react";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import type { LinkTextInputProps } from "./link-text-input.types";

/** Native keeps its original glyphs. The measurement layer paints highlights behind them. */
export const LinkTextInput = forwardRef<EditingTextInputHandle, LinkTextInputProps>(
  function LinkTextInputNative(
    { marksLinks: _, linkColor: __, linkChipColor: ___, syntaxColors: ____, ...props },
    ref,
  ) {
    return <EditingTextInput {...props} ref={ref} />;
  },
);
