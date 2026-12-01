import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountRelayTransportFactory } from "./account-transport";

const mocks = vi.hoisted(() => ({
  platform: "android",
  connect: vi.fn(),
  createHub: vi.fn(),
  browserAccount: false,
  getBrowserHubLink: vi.fn(),
  registerBrowserAccountTransport: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.platform;
    },
  },
}));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => null }));
vi.mock("./hub-account-transport", () => ({
  createHubAccountRelayTransportFactory: (options?: unknown) => {
    mocks.createHub(options);
    return mocks.connect;
  },
}));
vi.mock("../browser-account", () => ({
  supportsBrowserAccount: () => mocks.browserAccount,
  getBrowserHubLink: mocks.getBrowserHubLink,
  registerBrowserAccountTransport: mocks.registerBrowserAccountTransport,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.browserAccount = false;
});

describe("native mobile account transport selection", () => {
  it.each(["android", "ios"])("routes %s account relays through Hub transport", (platform) => {
    mocks.platform = platform;
    const target = { url: "ait+desktop://account-relay/11111111-1111-4111-8111-111111111111" };
    createAccountRelayTransportFactory(target);
    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(target);
  });
});

describe("web account transport selection", () => {
  const target = { url: "ait+desktop://account-relay/11111111-1111-4111-8111-111111111111" };

  it("routes a signed-in browser through its own Hub link", () => {
    mocks.platform = "web";
    mocks.browserAccount = true;
    createAccountRelayTransportFactory(target);
    expect(mocks.createHub).toHaveBeenCalledExactlyOnceWith({
      hub: mocks.getBrowserHubLink,
      register: mocks.registerBrowserAccountTransport,
    });
    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("refuses a relay where neither a desktop shell nor a browser account exists", () => {
    mocks.platform = "web";
    expect(() => createAccountRelayTransportFactory(target)).toThrow(
      "Online relay requires the native mobile or desktop app.",
    );
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
