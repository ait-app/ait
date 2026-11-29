/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: unknown) => `${key}${values ? JSON.stringify(values) : ""}`,
  }),
}));

import { BrowserPane as WebBrowserPane } from "./index.web";

// A bare "./index" resolves to the web file here; name the default file explicitly.
const { BrowserPane: NativeBrowserPane } =
  await vi.importActual<typeof import("./index")>("./index.tsx");

const props = { browserId: "browser-1", serverId: "srv-1", workspaceId: "ws-1", cwd: null };

afterEach(cleanup);

describe("BrowserPane outside the desktop app", () => {
  it("tells native users the browser is unavailable and names the session", () => {
    render(<NativeBrowserPane {...props} />);

    expect(screen.getByText("workspace.browser.unavailable.title")).toBeTruthy();
    expect(screen.getByText('workspace.browser.session{"browserId":"browser-1"}')).toBeTruthy();
    expect(screen.queryByText("workspace.browser.unavailable.subtitle")).toBeNull();
  });

  it("tells web users to use the desktop app and names the session", () => {
    render(<WebBrowserPane {...props} />);

    expect(screen.getByText("workspace.browser.unavailable.title")).toBeTruthy();
    expect(screen.getByText("workspace.browser.unavailable.subtitle")).toBeTruthy();
    expect(screen.getByText('workspace.browser.session{"browserId":"browser-1"}')).toBeTruthy();
    expect(document.querySelector("webview")).toBeNull();
  });
});
