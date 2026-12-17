// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { THEME_OPTIONS } from "@/styles/theme";
import { PermissionBadge, SharePrimaryButton } from "./share-ui";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

it("keeps permissions neutral even when their sync states are colored", () => {
  const view = render(<PermissionBadge permission="viewer" />);
  const read = view.getByText("sharing.permission.viewer").style.color;
  expect(read).toBeTruthy();
  for (const role of ["collaborator", "submitter", "custom", "operate"]) {
    view.rerender(<PermissionBadge permission={role} />);
    expect(view.getByText(`sharing.permission.${role}`).style.color).toBe(read);
  }
});

it("uses a solid neutral disabled button and preserves the primary fill during loading", () => {
  const button = (disabled: boolean, loading = false) => (
    <SharePrimaryButton disabled={disabled} loading={loading} onPress={vi.fn()}>
      Invite
    </SharePrimaryButton>
  );
  const view = render(button(false));
  const fill = () => view.getByRole("button").style.backgroundColor;
  const label = () => view.getByText("Invite").style.color;
  const active = [fill(), label()];
  view.rerender(button(true));
  expect(fill()).not.toBe(active[0]);
  expect(label()).not.toBe(active[1]);
  expect(view.getByRole("button").style.opacity).toBe("1");
  view.rerender(button(true, true));
  expect([fill(), label()]).toEqual(active);
  expect(view.getByRole("button").style.opacity).toBe("1");
});

for (const option of THEME_OPTIONS) {
  if (option.name === "auto") continue;
  const { theme } = option;
  it(`matches the guest label to the bubble hue for ${option.name}`, () => {
    const hue = theme.colors.accentText;
    const rgb = [1, 3, 5].map((start) => Number.parseInt(hue.slice(start, start + 2), 16));
    expect(theme.colors.linkChip).toContain(`rgba(${rgb.join(", ")},`);
  });
}
