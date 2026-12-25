import { Bot, Cloud } from "lucide-react-native";
import { SvgXml } from "react-native-svg";
import { describe, expect, it } from "vitest";
import { replaceProviderSnapshotIcons } from "@/data/provider-icon-name";
import { getProviderIcon, type ProviderIconComponent } from "./provider-icons";
import { ACP_PROVIDER_ICON_SVGS } from "@/assets/acp-provider-icons";
import { ACP_PROVIDER_CATALOG } from "@/data/acp-provider-catalog";
import {
  BUILTIN_PROVIDER_ICON_NAMES,
  KNOWN_PROVIDER_ICON_NAMES,
} from "@ait/protocol/provider-icon-names";

function renderIcon(Component: ProviderIconComponent) {
  if (typeof Component !== "function") throw new Error("Expected a function component");
  return (Component as (props: { size: number; color: string }) => unknown)({
    size: 18,
    color: "#123456",
  });
}

describe("getProviderIcon", () => {
  it("distinguishes the Cloud adapter from local Codex", () => {
    expect(getProviderIcon("codex-cloud")).toBe(Cloud);
  });

  it("renders Antigravity with the existing AGY brand asset", () => {
    expect(renderIcon(getProviderIcon("antigravity"))).toMatchObject({
      type: SvgXml,
      props: { xml: ACP_PROVIDER_ICON_SVGS.agy, width: 18, height: 18, color: "#123456" },
    });
  });
  it("renders registered snapshot SVG metadata with the requested size and color", () => {
    const svg = '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" /></svg>';
    replaceProviderSnapshotIcons("server-1", [{ provider: "rendered-provider", iconSvg: svg }]);

    const rendered = renderIcon(getProviderIcon("rendered-provider", "server-1"));

    expect(rendered).toMatchObject({
      type: SvgXml,
      props: { xml: svg, width: 18, height: 18, color: "#123456" },
    });
  });

  it("uses the normal Bot fallback without snapshot SVG metadata", () => {
    replaceProviderSnapshotIcons("server-1", [{ provider: "plain-provider" }]);

    expect(getProviderIcon("plain-provider", "server-1")).toBe(Bot);
  });

  it("reuses a snapshot icon while its SVG is unchanged and replaces it when the host sends a new one", () => {
    const first = '<svg viewBox="0 0 24 24"><path d="M1 1h2v2H1z" /></svg>';
    const second = '<svg viewBox="0 0 24 24"><path d="M5 5h2v2H5z" /></svg>';
    replaceProviderSnapshotIcons("server-2", [{ provider: "changing-provider", iconSvg: first }]);
    const initial = getProviderIcon("changing-provider", "server-2");
    expect(getProviderIcon("changing-provider", "server-2")).toBe(initial);

    replaceProviderSnapshotIcons("server-2", [{ provider: "changing-provider", iconSvg: second }]);
    const replaced = getProviderIcon("changing-provider", "server-2");
    expect(replaced).not.toBe(initial);
    expect(renderIcon(replaced)).toMatchObject({ type: SvgXml, props: { xml: second } });
  });

  it("keeps one host's snapshot icon from leaking onto another host", () => {
    const svg = '<svg viewBox="0 0 24 24"><path d="M9 9h2v2H9z" /></svg>';
    replaceProviderSnapshotIcons("server-3", [{ provider: "host-only-provider", iconSvg: svg }]);
    expect(getProviderIcon("host-only-provider", "server-4")).toBe(Bot);
    expect(getProviderIcon("host-only-provider")).toBe(Bot);
  });

  it("renders a catalog provider with its catalog icon, built once", () => {
    const entry = ACP_PROVIDER_CATALOG.find(
      (candidate) => candidate.iconSvg !== null && getProviderIcon(candidate.id) !== Bot,
    );
    if (!entry) throw new Error("Expected a catalog provider with an icon");

    const icon = getProviderIcon(entry.id);
    expect(getProviderIcon(entry.id)).toBe(icon);
    expect(renderIcon(icon)).toMatchObject({
      type: SvgXml,
      props: { xml: entry.iconSvg, width: 18, height: 18, color: "#123456" },
    });
  });

  it("falls back to the Bot icon for a known provider id the catalog has no artwork for", () => {
    const catalogIconIds = new Set(
      ACP_PROVIDER_CATALOG.filter((entry) => entry.iconSvg).map((entry) => entry.id),
    );
    const builtinIds = new Set<string>(BUILTIN_PROVIDER_ICON_NAMES);
    const withoutArtwork = KNOWN_PROVIDER_ICON_NAMES.filter(
      (id) => !catalogIconIds.has(id) && !builtinIds.has(id),
    );
    for (const id of withoutArtwork) {
      expect(getProviderIcon(id)).toBe(Bot);
    }
    expect(getProviderIcon("provider-nobody-has-heard-of")).toBe(Bot);
  });
});
