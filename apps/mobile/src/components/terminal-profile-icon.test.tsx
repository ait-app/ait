/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TerminalProfileIcon } from "./terminal-profile-icon";

// The shared icon stubs render nothing; these name the icon and what it was given.
vi.mock("lucide-react-native", () => ({
  SquareTerminal: (props: { size?: number; color?: string }) => (
    <span data-icon="terminal" data-size={props.size} data-color={props.color} />
  ),
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (key: string) => (props: { size?: number; color?: string }) => (
    <span data-icon={`provider:${key}`} data-size={props.size} data-color={props.color} />
  ),
}));

afterEach(cleanup);

function icon(container: HTMLElement) {
  const element = container.firstElementChild as HTMLElement;
  return { ...element.dataset };
}

it("shows a generic terminal glyph for a profile without an icon", () => {
  const { container } = render(<TerminalProfileIcon iconKey={undefined} />);
  expect(icon(container)).toEqual({ icon: "terminal", size: "14", color: "#666666" });
});

it("shows the provider's icon, muted, at the requested size", () => {
  const { container } = render(<TerminalProfileIcon iconKey="codex" size={20} />);
  expect(icon(container)).toEqual({ icon: "provider:codex", size: "20", color: "#666666" });
});
