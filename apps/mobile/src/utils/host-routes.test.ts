import { describe, expect, it } from "vitest";
import {
  buildAgentProfileCreateRoute,
  buildAgentProfileEditRoute,
  buildBotsRoute,
  buildHostAgentDetailRoute,
  buildHostRootRoute,
  buildHostWorkspaceOpenRoute,
  buildHostWorkspaceRoute,
  buildNewWorkspaceRoute,
  buildOpenProjectRoute,
  buildSchedulesRoute,
  buildSessionsRoute,
  buildSettingsAddHostRoute,
  buildSettingsHostRoute,
  buildSettingsHostSectionRoute,
  buildSettingsRoute,
  buildTasksRoute,
  buildProjectSettingsRoute,
  buildProjectsSettingsRoute,
  decodeFilePathFromPathSegment,
  decodeWorkspaceIdFromPathSegment,
  encodeFilePathForPathSegment,
  encodeWorkspaceIdForPathSegment,
  getParamValue,
  isSettingsSectionSlug,
  normalizeHostSectionSlug,
  normalizeProjectSettingsRouteId,
  getHostWorkspaceOpenParamFromPathname,
  parseHostWorkspaceRouteFromPathname,
  parseServerIdFromPathname,
  parseWorkspaceOpenIntent,
  stripHostWorkspaceRouteEchoSearch,
} from "./host-routes";

describe("workspace route parsing", () => {
  it("keeps URL-safe workspace IDs unencoded", () => {
    expect(encodeWorkspaceIdForPathSegment("164")).toBe("164");
    expect(decodeWorkspaceIdFromPathSegment("164")).toBe("164");
    expect(decodeWorkspaceIdFromPathSegment("wks_10b3479c955fcc4c")).toBe("wks_10b3479c955fcc4c");
  });

  it("encodes non-URL-safe workspace IDs as base64url", () => {
    expect(encodeWorkspaceIdForPathSegment("/tmp/repo")).toBe("b64_L3RtcC9yZXBv");
    expect(decodeWorkspaceIdFromPathSegment("L3RtcC9yZXBv")).toBe("/tmp/repo");
  });

  it("decodes non-canonical base64url workspace IDs used by older links", () => {
    expect(decodeWorkspaceIdFromPathSegment("L2hvbWUvdXNlci9kZXYvcGFzZW8")).toBe(
      "/home/user/dev/paseo",
    );
  });

  it("encodes file paths as base64url (no padding)", () => {
    const encoded = encodeFilePathForPathSegment("src/index.ts");
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeFilePathFromPathSegment(encoded)).toBe("src/index.ts");
  });

  it("parses workspace route with a plain workspace id", () => {
    expect(parseHostWorkspaceRouteFromPathname("/h/local/workspace/164")).toEqual({
      serverId: "local",
      workspaceId: "164",
    });
  });

  it("parses workspace route with legacy base64 path", () => {
    expect(parseHostWorkspaceRouteFromPathname("/h/local/workspace/L3RtcC9yZXBv")).toEqual({
      serverId: "local",
      workspaceId: "/tmp/repo",
    });
  });

  it("does not treat /tab routes as valid workspace routes", () => {
    expect(
      parseHostWorkspaceRouteFromPathname("/h/local/workspace/L3RtcC9yZXBv/tab/draft_abc123"),
    ).toBeNull();
  });

  it("builds plain workspace routes for URL-safe ids", () => {
    expect(buildHostWorkspaceRoute("local", "164")).toBe("/h/local/workspace/164");
  });

  it("builds base64url workspace routes for legacy paths", () => {
    expect(buildHostWorkspaceRoute("local", "/tmp/repo")).toBe(
      "/h/local/workspace/b64_L3RtcC9yZXBv",
    );
  });

  it("builds host root routes", () => {
    expect(buildHostRootRoute("local")).toBe("/h/local");
  });

  it("parses workspace open intent from pathname query", () => {
    expect(
      parseWorkspaceOpenIntent(
        getHostWorkspaceOpenParamFromPathname("/h/local/workspace/164?open=agent%3Aagent-1"),
      ),
    ).toEqual({
      kind: "agent",
      agentId: "agent-1",
    });
    expect(parseWorkspaceOpenIntent("terminal:term-1")).toEqual({
      kind: "terminal",
      terminalId: "term-1",
    });
    expect(parseWorkspaceOpenIntent("draft:new")).toEqual({
      kind: "draft",
      draftId: "new",
    });
    expect(parseWorkspaceOpenIntent("file:c3JjL2luZGV4LnRz")).toEqual({
      kind: "file",
      path: "src/index.ts",
    });
    expect(parseWorkspaceOpenIntent("setup:L3RtcC9yZXBv")).toEqual({
      kind: "setup",
      workspaceId: "/tmp/repo",
    });
  });

  it("uses the plain workspace route when workspace context is provided", () => {
    expect(buildHostAgentDetailRoute("local", "agent-1", "164")).toBe(
      "/h/local/workspace/164?open=agent%3Aagent-1",
    );
  });

  it("builds workspace routes with a one-shot open intent", () => {
    expect(buildHostWorkspaceOpenRoute("local", "164", "draft:new")).toBe(
      "/h/local/workspace/164?open=draft%3Anew",
    );
  });

  it("strips route params repeated as workspace route search params", () => {
    expect(
      stripHostWorkspaceRouteEchoSearch(
        "/h/local/workspace/164?serverId=local&workspaceId=164&open=agent%3Aagent-1#pane",
      ),
    ).toBe("/h/local/workspace/164?open=agent%3Aagent-1#pane");
  });

  it("keeps non-route workspace search params", () => {
    expect(stripHostWorkspaceRouteEchoSearch("/h/local/workspace/164?workspaceId=other")).toBe(
      "/h/local/workspace/164?workspaceId=other",
    );
  });

  it("strips the React Navigation nested pop hint from workspace route search params", () => {
    expect(stripHostWorkspaceRouteEchoSearch("/h/local/workspace/164?pop=true")).toBe(
      "/h/local/workspace/164",
    );
    expect(
      stripHostWorkspaceRouteEchoSearch("/h/local/workspace/164?pop=true&open=agent%3Aagent-1"),
    ).toBe("/h/local/workspace/164?open=agent%3Aagent-1");
  });

  it("keeps non-navigation pop search params", () => {
    expect(stripHostWorkspaceRouteEchoSearch("/h/local/workspace/164?pop=false")).toBe(
      "/h/local/workspace/164?pop=false",
    );
    expect(stripHostWorkspaceRouteEchoSearch("/new?pop=true")).toBe("/new?pop=true");
  });

  it("strips encoded workspace route echoes", () => {
    expect(
      stripHostWorkspaceRouteEchoSearch(
        "/h/local/workspace/b64_L3RtcC9yZXBv?workspaceId=%2Ftmp%2Frepo",
      ),
    ).toBe("/h/local/workspace/b64_L3RtcC9yZXBv");
  });

  it("round-trips URL-safe IDs through encode/decode", () => {
    const ids = ["1", "40", "164", "9999", "workspace-1", "opaque_id.v2~test"];
    for (const id of ids) {
      const encoded = encodeWorkspaceIdForPathSegment(id);
      const decoded = decodeWorkspaceIdFromPathSegment(encoded);
      expect(decoded).toBe(id);
    }
  });

  it("round-trips opaque IDs with reserved characters through base64 encoding", () => {
    const id = "  team/setup:id#1  ";
    const encoded = encodeWorkspaceIdForPathSegment(id);
    expect(encoded).toBe("b64_dGVhbS9zZXR1cDppZCMx");
    expect(decodeWorkspaceIdFromPathSegment(encoded)).toBe("team/setup:id#1");
  });
});

describe("projects settings routes", () => {
  it("buildSettingsAddHostRoute opens settings with the add-host flag", () => {
    expect(buildSettingsAddHostRoute()).toBe("/settings/general?addHost=1");
  });

  it("buildSettingsAddHostRoute accepts a repeatable intent id", () => {
    expect(buildSettingsAddHostRoute("retry 1")).toBe("/settings/general?addHost=retry%201");
  });

  it("buildProjectsSettingsRoute scopes the list to a host", () => {
    expect(buildProjectsSettingsRoute("host a")).toBe("/settings/hosts/host%20a/projects");
  });

  it("buildProjectSettingsRoute addresses a host-local project id", () => {
    expect(buildProjectSettingsRoute("host a", "project/1")).toBe(
      "/settings/hosts/host%20a/projects/project%2F1",
    );
  });

  it("keeps route ids opaque", () => {
    expect(normalizeProjectSettingsRouteId("project%2F1")).toBe("project%2F1");
  });
});

describe("agent profile settings routes", () => {
  it("buildAgentProfileCreateRoute addresses the host's create form", () => {
    expect(buildAgentProfileCreateRoute("host a")).toBe(
      "/settings/hosts/host%20a/agent-profiles/create",
    );
  });

  it("buildAgentProfileEditRoute addresses a stored profile under the edit segment", () => {
    expect(buildAgentProfileEditRoute("host a", "agent_profile_1")).toBe(
      "/settings/hosts/host%20a/agent-profiles/edit/agent_profile_1",
    );
  });

  it("keeps ids that name route segments addressable", () => {
    // The edit route sits one segment deeper than create, so no id value can
    // shadow the static create route — including the literal "create".
    expect(buildAgentProfileEditRoute("h1", "create")).toBe(
      "/settings/hosts/h1/agent-profiles/edit/create",
    );
    expect(buildAgentProfileEditRoute("h1", "edit")).toBe(
      "/settings/hosts/h1/agent-profiles/edit/edit",
    );
    expect(buildAgentProfileEditRoute("h1", "new")).toBe(
      "/settings/hosts/h1/agent-profiles/edit/new",
    );
  });

  it("keeps opaque ids with reserved characters intact", () => {
    expect(buildAgentProfileEditRoute("h1", "legacy_favorite:mock:model/1")).toBe(
      "/settings/hosts/h1/agent-profiles/edit/legacy_favorite%3Amock%3Amodel%2F1",
    );
    expect(buildAgentProfileEditRoute("h1", "a b")).toBe(
      "/settings/hosts/h1/agent-profiles/edit/a%20b",
    );
  });

  it("requires non-empty ids", () => {
    expect(() => buildAgentProfileCreateRoute("  ")).toThrow();
    expect(() => buildAgentProfileEditRoute("h1", "  ")).toThrow();
    expect(() => buildAgentProfileEditRoute("", "p1")).toThrow();
  });
});

describe("global routes", () => {
  it("buildSessionsRoute returns the all-host Sessions route", () => {
    expect(buildSessionsRoute()).toBe("/sessions");
  });

  it("buildNewWorkspaceRoute returns the all-host New Workspace route", () => {
    expect(buildNewWorkspaceRoute()).toBe("/new");
  });

  it("buildNewWorkspaceRoute accepts an initial host", () => {
    expect(buildNewWorkspaceRoute({ serverId: "local" })).toBe("/new?serverId=local");
  });

  it("buildNewWorkspaceRoute accepts initial project context", () => {
    expect(
      buildNewWorkspaceRoute({
        serverId: "local",
        sourceDirectory: "/repo/project",
        displayName: "Project",
        projectId: "project-1",
      }),
    ).toBe("/new?serverId=local&dir=%2Frepo%2Fproject&name=Project&projectId=project-1");
  });

  it("buildNewWorkspaceRoute carries a draft context id", () => {
    expect(
      buildNewWorkspaceRoute({
        serverId: "local",
        sourceDirectory: "/repo/project",
        draftId: "draft-1",
      }),
    ).toBe("/new?serverId=local&dir=%2Frepo%2Fproject&draftId=draft-1");
  });
});

describe("host settings section slugs", () => {
  it("keeps current host settings sections", () => {
    expect(normalizeHostSectionSlug("connections")).toBe("connections");
    expect(normalizeHostSectionSlug("agents")).toBe("agents");
    expect(normalizeHostSectionSlug("metadata")).toBe("metadata");
    expect(normalizeHostSectionSlug("workspaces")).toBe("workspaces");
    expect(normalizeHostSectionSlug("storage")).toBe("storage");
    expect(normalizeHostSectionSlug("projects")).toBe("projects");
    expect(normalizeHostSectionSlug("providers")).toBe("providers");
    expect(normalizeHostSectionSlug("usage")).toBe("usage");
    expect(normalizeHostSectionSlug("host")).toBe("host");
  });

  it("does not expose removed host settings", () => {
    expect(normalizeHostSectionSlug("plugins")).toBeNull();
    expect(normalizeHostSectionSlug("pair-device")).toBeNull();
  });

  it("maps old host settings sections to their new names", () => {
    expect(normalizeHostSectionSlug("orchestration")).toBe("agents");
    expect(normalizeHostSectionSlug("daemon")).toBe("host");
  });
});

describe("settings section slugs", () => {
  it("includes desktop notification settings", () => {
    expect(isSettingsSectionSlug("notifications")).toBe(true);
  });

  it("no longer treats daemon as a valid app-level settings section", () => {
    expect(isSettingsSectionSlug("daemon")).toBe(false);
  });
});

describe("route param values", () => {
  it("trims a single param", () => {
    expect(getParamValue("  server-1  ")).toBe("server-1");
  });

  it("takes the first of a repeated param", () => {
    expect(getParamValue([" first ", "second"])).toBe("first");
    expect(getParamValue([])).toBe("");
  });

  it("returns an empty string for a missing param", () => {
    expect(getParamValue(undefined)).toBe("");
  });
});

describe("invalid route input", () => {
  it.each([
    ["agent:   ", "a blank payload"],
    ["file:not base64!", "an undecodable file path"],
    ["file:%20", "a blank file path"],
    ["setup:b64_!!!", "an undecodable workspace id"],
    ["unknown:value", "an unknown kind"],
  ])("rejects the open intent %s (%s)", (value) => {
    expect(parseWorkspaceOpenIntent(value)).toBeNull();
  });

  it("finds no open intent without a query or with an invalid one", () => {
    expect(getHostWorkspaceOpenParamFromPathname("/h/local/workspace/164")).toBeNull();
    expect(getHostWorkspaceOpenParamFromPathname("/h/local/workspace/164?open=bogus")).toBeNull();
    expect(getHostWorkspaceOpenParamFromPathname("/h/local/workspace/164?open=draft%3Anew#x")).toBe(
      "draft:new",
    );
  });

  it("encodes and decodes blank ids as empty", () => {
    expect(encodeWorkspaceIdForPathSegment("  ")).toBe("");
    expect(decodeWorkspaceIdFromPathSegment("  ")).toBeNull();
    expect(decodeWorkspaceIdFromPathSegment("%20")).toBeNull();
    expect(decodeWorkspaceIdFromPathSegment("b64_")).toBeNull();
    expect(encodeFilePathForPathSegment(" ")).toBe("");
    expect(decodeFilePathFromPathSegment(" ")).toBeNull();
  });

  it("decodes a non-canonical legacy base64 path without the prefix", () => {
    expect(decodeWorkspaceIdFromPathSegment("L3RtcC9yZR")).toBe("/tmp/re");
  });

  it("parses the host id from host routes only", () => {
    expect(parseServerIdFromPathname("/h/my%20host/workspace/1?x=1")).toBe("my host");
    expect(parseServerIdFromPathname("/h/local")).toBe("local");
    expect(parseServerIdFromPathname("/settings")).toBeNull();
  });

  it("rejects workspace routes with a blank host or workspace", () => {
    expect(parseHostWorkspaceRouteFromPathname("/h/%20/workspace/164")).toBeNull();
    expect(parseHostWorkspaceRouteFromPathname("/h/local/workspace/%20")).toBeNull();
  });

  it("falls back to the root route for blank route parts", () => {
    expect(buildHostWorkspaceRoute(" ", "164")).toBe("/");
    expect(buildHostWorkspaceOpenRoute("local", "164", " ")).toBe("/h/local/workspace/164");
    expect(buildHostWorkspaceOpenRoute(" ", "164", "draft:new")).toBe("/");
    expect(buildHostAgentDetailRoute("local", " ", "164")).toBe("/");
    expect(buildHostAgentDetailRoute(" ", "agent-1")).toBe("/");
    expect(buildHostRootRoute(" ")).toBe("/");
  });

  it("links an agent without a workspace through the agent deep link", () => {
    const route = buildHostAgentDetailRoute("local", "agent-1");
    expect(route).not.toBe("/");
    expect(route).toContain("agent-1");
    expect(route).toContain("local");
  });

  it("requires a host for host settings routes", () => {
    expect(buildSettingsHostRoute("my host")).toBe("/settings/hosts/my%20host");
    expect(buildSettingsHostSectionRoute("local", "providers")).toBe(
      "/settings/hosts/local/providers",
    );
    expect(() => buildSettingsHostRoute(" ")).toThrow("non-empty serverId");
    expect(() => buildSettingsHostSectionRoute(" ", "providers")).toThrow("non-empty serverId");
    expect(() => buildProjectsSettingsRoute(" ")).toThrow("non-empty serverId");
    expect(() => buildProjectSettingsRoute("local", " ")).toThrow("serverId and projectId");
  });
});

describe("fixed app routes", () => {
  it("builds the app-level routes", () => {
    expect(buildTasksRoute()).toBe("/tasks");
    expect(buildSchedulesRoute()).toBe("/schedules");
    expect(buildBotsRoute()).toBe("/bots");
    expect(buildOpenProjectRoute()).toBe("/open-project");
    expect(buildSettingsRoute()).toBe("/settings");
  });
});
