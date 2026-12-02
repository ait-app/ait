import { createElement, type PropsWithChildren, type ReactNode } from "react";
import { View, type ViewProps } from "react-native";

// Browser tests exercise the content and layout; native mask rendering needs a native host.
export default function MaskedView({
  maskElement: _maskElement,
  ...props
}: PropsWithChildren<ViewProps & { maskElement?: ReactNode }>) {
  return createElement(View, props);
}
