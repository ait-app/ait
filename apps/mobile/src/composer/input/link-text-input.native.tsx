import React, { forwardRef } from "react";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import type { LinkTextInputProps } from "./link-text-input.types";

/** The native input draws its text in one style, so a URL in it is not marked. */
export const LinkTextInput = forwardRef<EditingTextInputHandle, LinkTextInputProps>(
  function LinkTextInputNative(
    { marksLinks: _, linkColor: __, linkChipColor: ___, ...props },
    ref,
  ) {
    return <EditingTextInput {...props} ref={ref} />;
  },
);
