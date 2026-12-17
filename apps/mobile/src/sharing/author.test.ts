import { expect, it } from "vitest";
import type { TFunction } from "i18next";
import { authorLabel } from "./author";

const t = ((key: string, options?: { id: string }) =>
  key === "sharing.owner" ? "Owner" : `Guest ${options?.id}`) as TFunction;

it("keeps account attribution distinct even for a guest named Owner", () => {
  const guest = {
    kind: "guest" as const,
    userId: "11111111-2222",
    shareId: "share",
    displayName: "Owner",
    groupName: "Design",
    deviceName: "Pixel",
  };
  expect(authorLabel(guest, undefined, t)).toBe("Guest 11111111 · Owner · Design · Pixel");
  expect(authorLabel({ kind: "owner" }, { userId: "22222222-3333", displayName: "Alex" }, t)).toBe(
    "Owner · Alex · 22222222",
  );
});

it("identifies the calling Agent separately from the account that owns it", () => {
  expect(
    authorLabel(
      { kind: "agent", shortId: "af13d075" },
      { userId: "owner", displayName: "Alex" },
      t,
    ),
  ).toBe("Agent · af13d075");
});

it("keeps old receipts readable without guessing a group or device", () => {
  expect(
    authorLabel({ kind: "guest", userId: "11111111-2222", shareId: "share" }, undefined, t),
  ).toBe("Guest 11111111");
  expect(authorLabel({ kind: "owner" }, undefined, t)).toBe("Owner");
});
