// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18next";
import { showAlert } from "@/utils/show-alert";
import { VisitorName } from "./visitor-name";

vi.mock("@/constants/platform", () => ({ isNative: true }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/utils/show-alert", () => ({ showAlert: vi.fn() }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children, onLongPress }: { children: ReactNode; onLongPress: () => void }) => (
    <button onContextMenu={onLongPress}>{children}</button>
  ),
  TooltipContent: () => null,
}));

afterEach(cleanup);

it.each([
  ["zh-CN", "王磊", "王磊的账号", "账号 ID："],
  ["en", "Leo Wang", "Leo Wang's account", "Account ID: "],
])(
  "identifies the visitor and their account on native long press in %s",
  async (lang, name, title, prefix) => {
    await i18n.changeLanguage(lang);
    const id = "3e27d140-18eb-4948-b358-f5b761cce141";
    const view = render(
      <VisitorName name={name} userId={id}>
        <span>{name}</span>
      </VisitorName>,
    );
    expect(view.container.textContent).toBe(name);
    fireEvent.contextMenu(view.getByText(name));
    expect(showAlert).toHaveBeenLastCalledWith(title, prefix + id);
  },
);
