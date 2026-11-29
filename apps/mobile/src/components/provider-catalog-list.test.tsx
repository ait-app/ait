// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ProviderCatalogList } from "./provider-catalog-list";

const env = vi.hoisted(() => ({
  installed: undefined as Array<{ provider: string }> | undefined,
  snapshotServerId: null as string | null,
  openExternalUrl: vi.fn(async (_url: string) => undefined),
}));

vi.mock("@/data/acp-provider-catalog", () => ({
  ACP_PROVIDER_CATALOG: [
    {
      id: "amp-acp",
      title: "Amp",
      description: "ACP wrapper for Amp",
      version: "0.7.0",
      iconSvg: "<svg id='amp' />",
      installLink: "https://example.com/amp",
      command: ["npx", "amp"],
    },
    {
      id: "auggie",
      title: "Auggie CLI",
      description: "Augment Code's software agent",
      version: "0.9.1",
      iconSvg: null,
      installLink: "https://example.com/auggie",
      command: ["auggie"],
    },
    {
      id: "bare-agent",
      title: "Bare",
      description: "",
      version: "1.0.0",
      iconSvg: null,
      installLink: "https://example.com/bare",
      command: ["bare"],
    },
  ],
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: (serverId: string) => {
    env.snapshotServerId = serverId;
    return { entries: env.installed };
  },
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: env.openExternalUrl }));
vi.mock("react-native-svg", () => ({
  SvgXml: ({ xml }: { xml: string }) => <span data-testid="remote-icon" data-xml={xml} />,
}));
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  PackagePlus: () => <span data-testid="fallback-icon" />,
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    testID,
    onChangeText,
    placeholder,
    accessibilityLabel,
  }: {
    testID: string;
    onChangeText: (value: string) => void;
    placeholder?: string;
    accessibilityLabel?: string;
  }) => (
    <input
      data-testid={testID}
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    onPress,
    children,
    disabled,
    loading,
    testID,
  }: {
    onPress: () => void;
    children: ReactNode;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      data-loading={String(Boolean(loading))}
      onClick={onPress}
      disabled={disabled}
    >
      {children}
    </button>
  ),
}));

function renderList(installingProviderId: string | null = null) {
  const onInstall = vi.fn();
  render(
    <ProviderCatalogList
      serverId="server-1"
      installingProviderId={installingProviderId}
      onInstall={onInstall}
    />,
  );
  return { onInstall };
}

const listedIds = () =>
  screen
    .queryAllByTestId(/^install-provider-/)
    .map((node) => node.getAttribute("data-testid")?.replace("install-provider-", ""));
const search = (value: string) =>
  fireEvent.change(screen.getByTestId("provider-catalog-search"), { target: { value } });

beforeEach(async () => {
  vi.stubGlobal("React", React);
  env.installed = undefined;
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ProviderCatalogList", () => {
  it("lists every catalog provider with its version and description", () => {
    renderList();
    expect(env.snapshotServerId).toBe("server-1");
    expect(listedIds()).toEqual(["amp-acp", "auggie", "bare-agent"]);
    expect(screen.getByText("Amp")).toBeTruthy();
    expect(screen.getByText("0.7.0")).toBeTruthy();
    expect(screen.getByText("ACP wrapper for Amp")).toBeTruthy();
    // A provider without a description is identified by its id instead.
    expect(screen.getByText("bare-agent")).toBeTruthy();
  });

  it("draws the provider's own icon when it ships one and a package icon otherwise", () => {
    renderList();
    expect(
      screen.getAllByTestId("remote-icon").map((node) => node.getAttribute("data-xml")),
    ).toEqual(["<svg id='amp' />"]);
    expect(screen.getAllByTestId("fallback-icon")).toHaveLength(2);
  });

  it("leaves out providers the host already has", () => {
    env.installed = [{ provider: "auggie" }, { provider: "codex" }];
    renderList();
    expect(listedIds()).toEqual(["amp-acp", "bare-agent"]);
  });

  it.each([
    ["AUGGIE cli", ["auggie"]],
    ["  bare-ag ", ["bare-agent"]],
    ["software agent", ["auggie"]],
    ["a", ["amp-acp", "auggie", "bare-agent"]],
  ])("searches titles, ids and descriptions: %j", (query, expected) => {
    renderList();
    search(query);
    expect(listedIds()).toEqual(expected);
  });

  it("says so when nothing matches, and recovers when the search is cleared", () => {
    renderList();
    search("zzzz");
    expect(listedIds()).toEqual([]);
    expect(screen.getByText("No providers found")).toBeTruthy();

    search("");
    expect(listedIds()).toHaveLength(3);
    expect(screen.queryByText("No providers found")).toBeNull();
  });

  it("says so when every catalog provider is already installed", () => {
    env.installed = [{ provider: "amp-acp" }, { provider: "auggie" }, { provider: "bare-agent" }];
    renderList();
    expect(screen.getByText("No providers found")).toBeTruthy();
  });

  it("installs the chosen provider's catalog entry", () => {
    const { onInstall } = renderList();
    fireEvent.click(screen.getByTestId("install-provider-auggie"));
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onInstall.mock.calls[0][0]).toMatchObject({ id: "auggie", command: ["auggie"] });
  });

  it("marks only the provider being installed as busy", () => {
    renderList("auggie");
    const installing = screen.getByTestId("install-provider-auggie") as HTMLButtonElement;
    expect(installing.textContent).toBe("Adding");
    expect(installing.disabled).toBe(true);
    expect(installing.getAttribute("data-loading")).toBe("true");

    const idle = screen.getByTestId("install-provider-amp-acp") as HTMLButtonElement;
    expect(idle.textContent).toBe("Add");
    expect(idle.disabled).toBe(false);
  });

  it("opens the provider's install instructions outside the app", () => {
    renderList();
    fireEvent.click(screen.getByRole("link", { name: "Auggie CLI install instructions" }));
    expect(env.openExternalUrl).toHaveBeenCalledWith("https://example.com/auggie");
  });
});
