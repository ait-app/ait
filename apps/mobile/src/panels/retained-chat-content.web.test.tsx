/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import { RetainedChatContent } from "./retained-chat-content.web";

let renders = 0;

function Chat() {
  renders += 1;
  return <div data-testid="chat" />;
}

type RetainedComponent = (props: { children: React.ReactNode }) => React.ReactNode;

function tree(active: boolean, Retained: RetainedComponent, label: string) {
  return (
    <RetainedPanelActiveContext.Provider value={active}>
      <Retained>
        <Chat />
        <span>{label}</span>
      </Retained>
    </RetainedPanelActiveContext.Provider>
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  renders = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RetainedChatContent on web", () => {
  it("renders an active chat", () => {
    render(tree(true, RetainedChatContent, "first"));

    expect(screen.getByTestId("chat")).toBeTruthy();
    expect(screen.getByText("first")).toBeTruthy();
  });

  it("stops updating a hidden chat and catches up when it is shown again", () => {
    const view = render(tree(true, RetainedChatContent, "first"));

    view.rerender(tree(false, RetainedChatContent, "first"));
    const rendersWhenHidden = renders;
    view.rerender(tree(false, RetainedChatContent, "second"));

    expect(renders).toBe(rendersWhenHidden);
    expect(screen.queryByText("second")).toBeNull();

    view.rerender(tree(true, RetainedChatContent, "second"));

    expect(screen.getByText("second")).toBeTruthy();
    expect(screen.getByTestId("chat")).toBeTruthy();
  });

  it("starts a chat that mounts hidden without rendering it", () => {
    render(tree(false, RetainedChatContent, "first"));

    expect(renders).toBe(0);
    expect(screen.queryByTestId("chat")).toBeNull();
  });
});

// The test resolver prefers `.web` files, so the native wrapper is loaded by its full file
// name; the name is held in a variable because TypeScript rejects a literal `.tsx` specifier.
const nativeFile = "./retained-chat-content.tsx";
const native = (await import(
  /* @vite-ignore */ nativeFile
)) as typeof import("./retained-chat-content");

describe("RetainedChatContent on native", () => {
  it("keeps rendering a hidden chat", () => {
    const view = render(tree(false, native.RetainedChatContent, "first"));
    view.rerender(tree(false, native.RetainedChatContent, "second"));

    expect(screen.getByTestId("chat")).toBeTruthy();
    expect(screen.getByText("second")).toBeTruthy();
  });
});
