// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RewindComposerRestoreProvider, useRewindComposerRestore } from "./composer-restore";

afterEach(cleanup);

function mount(draft: string) {
  const setText = vi.fn();
  const onRewindComplete = vi.fn();
  const textSource = { getSnapshot: () => draft, subscribe: () => () => {} };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RewindComposerRestoreProvider
      textSource={textSource}
      setText={setText}
      onRewindComplete={onRewindComplete}
    >
      {children}
    </RewindComposerRestoreProvider>
  );
  const { result } = renderHook(() => useRewindComposerRestore(), { wrapper });
  return { restore: result.current, setText, onRewindComplete };
}

describe("RewindComposerRestoreProvider", () => {
  it("puts the rewound message back into an empty composer", () => {
    const { restore, setText, onRewindComplete } = mount("");
    restore?.completeRewind("message before rewind");
    expect(setText).toHaveBeenCalledWith("message before rewind");
    expect(onRewindComplete).toHaveBeenCalledTimes(1);
  });

  it("leaves a draft the user has already started, and still finishes the rewind", () => {
    const { restore, setText, onRewindComplete } = mount("keep this draft");
    restore?.completeRewind("message before rewind");
    expect(setText).not.toHaveBeenCalled();
    expect(onRewindComplete).toHaveBeenCalledTimes(1);
  });

  it("does not touch the composer when there is nothing to restore", () => {
    const { restore, setText, onRewindComplete } = mount("");
    restore?.completeRewind("");
    expect(setText).not.toHaveBeenCalled();
    expect(onRewindComplete).toHaveBeenCalledTimes(1);
  });

  it("is absent outside a composer", () => {
    expect(renderHook(() => useRewindComposerRestore()).result.current).toBeNull();
  });
});
