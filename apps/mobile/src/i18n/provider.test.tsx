// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "./i18next";
import { I18nProvider } from "./provider";

const harness = vi.hoisted(() => ({
  language: "system",
  web: false,
  deviceLocales: ["fr-FR"],
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { language: harness.language } }),
}));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return harness.web;
  },
}));
vi.mock("expo-localization", () => ({
  getLocales: () => harness.deviceLocales.map((languageTag) => ({ languageTag })),
}));

function CurrentLanguage() {
  const { i18n: active } = useTranslation();
  return <span>{active.language}</span>;
}

function renderLanguage(): string | null {
  render(
    <I18nProvider>
      <CurrentLanguage />
    </I18nProvider>,
  );
  return screen.getByText(/./).textContent;
}

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  harness.language = "system";
  harness.web = false;
  harness.deviceLocales = ["fr-FR"];
  await i18n.changeLanguage("en");
});

describe("I18nProvider", () => {
  it("renders children in the language chosen in settings", () => {
    harness.language = "ja";
    expect(renderLanguage()).toBe("ja");
  });

  it("follows the device locale on native when settings follow the system", () => {
    expect(renderLanguage()).toBe("fr");
  });

  it("follows the browser's preferred languages on the web", () => {
    harness.web = true;
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ko-KR", "en-US"]);
    expect(renderLanguage()).toBe("ko");
  });

  it("falls back to the device locale when the browser reports no languages", () => {
    harness.web = true;
    harness.deviceLocales = ["pt-BR"];
    vi.spyOn(navigator, "languages", "get").mockReturnValue([]);
    expect(renderLanguage()).toBe("pt-BR");
  });
});
