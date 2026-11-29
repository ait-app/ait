import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(),
  loadAppSettingsFromStorage: vi.fn(),
  persistAppSettings: vi.fn(),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock("@/hooks/use-settings", () => ({
  loadAppSettingsFromStorage: mocks.loadAppSettingsFromStorage,
  persistAppSettings: mocks.persistAppSettings,
}));

import { openServiceUrl } from "./open-service-url";

const URL_TO_OPEN = "http://localhost:5173/";

function stubDesktop(askWithCheckbox?: unknown): void {
  vi.stubGlobal("window", { paseoDesktop: { dialog: { askWithCheckbox } } });
}

beforeEach(() => {
  mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
  mocks.persistAppSettings.mockReset().mockResolvedValue(undefined);
  mocks.loadAppSettingsFromStorage.mockReset().mockResolvedValue({ serviceUrlBehavior: "ask" });
});

afterEach(() => vi.unstubAllGlobals());

describe("openServiceUrl", () => {
  it("opens externally when the caller cannot show the URL in the app", async () => {
    stubDesktop();

    await openServiceUrl(URL_TO_OPEN);

    expect(mocks.openExternalUrl).toHaveBeenCalledWith(URL_TO_OPEN);
    expect(mocks.loadAppSettingsFromStorage).not.toHaveBeenCalled();
  });

  it("opens externally in a plain browser even when an in-app opener is offered", async () => {
    vi.stubGlobal("window", {});
    const openInApp = vi.fn();

    await openServiceUrl(URL_TO_OPEN, { openInApp });

    expect(openInApp).not.toHaveBeenCalled();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(URL_TO_OPEN);
  });

  it.each([
    ["in-app", 1, 0],
    ["external", 0, 1],
  ] as const)(
    "follows the saved %s preference without asking",
    async (behavior, inApp, external) => {
      const ask = vi.fn();
      stubDesktop(ask);
      mocks.loadAppSettingsFromStorage.mockResolvedValue({ serviceUrlBehavior: behavior });
      const openInApp = vi.fn();

      await openServiceUrl(URL_TO_OPEN, { openInApp });

      expect(ask).not.toHaveBeenCalled();
      expect(openInApp).toHaveBeenCalledTimes(inApp);
      expect(mocks.openExternalUrl).toHaveBeenCalledTimes(external);
    },
  );

  it("asks where to open the URL and remembers nothing unless told to", async () => {
    const ask = vi.fn(async () => ({ confirmed: true, dontAskAgain: false }));
    stubDesktop(ask);
    const openInApp = vi.fn();

    await openServiceUrl(URL_TO_OPEN, { openInApp });

    expect(ask).toHaveBeenCalledWith(i18n.t("serviceUrl.message", { url: URL_TO_OPEN }), {
      title: i18n.t("serviceUrl.title"),
      okLabel: i18n.t("serviceUrl.inPaseo"),
      cancelLabel: i18n.t("serviceUrl.externalBrowser"),
      checkboxLabel: i18n.t("serviceUrl.dontAskAgain"),
    });
    expect(openInApp).toHaveBeenCalledWith(URL_TO_OPEN);
    expect(mocks.openExternalUrl).not.toHaveBeenCalled();
    expect(mocks.persistAppSettings).not.toHaveBeenCalled();
  });

  it("saves the answer when the user asks not to be asked again", async () => {
    stubDesktop(vi.fn(async () => ({ confirmed: false, dontAskAgain: true })));
    const openInApp = vi.fn();

    await openServiceUrl(URL_TO_OPEN, { openInApp });

    expect(mocks.persistAppSettings).toHaveBeenCalledWith({ serviceUrlBehavior: "external" });
    expect(openInApp).not.toHaveBeenCalled();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(URL_TO_OPEN);
  });

  it("opens externally when the desktop app cannot ask", async () => {
    stubDesktop(undefined);
    const openInApp = vi.fn();

    await openServiceUrl(URL_TO_OPEN, { openInApp });

    expect(openInApp).not.toHaveBeenCalled();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(URL_TO_OPEN);
  });
});
