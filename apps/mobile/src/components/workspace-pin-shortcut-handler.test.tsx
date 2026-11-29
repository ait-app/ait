// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspacePinShortcutHandler } from "./workspace-pin-shortcut-handler";

const pinAction = vi.hoisted(() => ({ mounted: 0 }));
vi.mock("@/hooks/use-global-workspace-pin-action", async () => {
  const { useEffect } = await import("react");
  return {
    useGlobalWorkspacePinAction: () =>
      useEffect(() => {
        pinAction.mounted += 1;
        return () => {
          pinAction.mounted -= 1;
        };
      }, []),
  };
});

afterEach(cleanup);

it("keeps the global pin shortcut installed for as long as it is mounted, and draws nothing", () => {
  expect(pinAction.mounted).toBe(0);
  const view = render(<WorkspacePinShortcutHandler />);
  expect(pinAction.mounted).toBe(1);
  expect(view.container.childElementCount).toBe(0);
  view.unmount();
  expect(pinAction.mounted).toBe(0);
});
