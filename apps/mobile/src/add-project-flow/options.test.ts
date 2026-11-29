import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { AddProjectHost } from "./model";
import {
  addProjectMethodEmptyText,
  buildAddProjectMethods,
  buildCloneLocationOptions,
  buildManualGithubRepositoryChoices,
  buildSuggestedParentDirectories,
  filterAddProjectHosts,
  joinDirectoryPath,
  parentDirectory,
  pathBaseName,
} from "./options";

function host(patch: Partial<AddProjectHost> = {}): AddProjectHost {
  return {
    serverId: "srv-studio",
    label: "Studio Mac",
    canAddProject: true,
    canBrowse: true,
    canCloneGithubRepositories: true,
    canSearchGithubRepositories: true,
    canCreateDirectory: true,
    ...patch,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

describe("filterAddProjectHosts", () => {
  const hosts = [host(), host({ serverId: "srv-build", label: "Build box" })];

  it("returns every host for a blank query", () => {
    expect(filterAddProjectHosts(hosts, "   ")).toBe(hosts);
  });

  it("matches by label or server id, ignoring case and padding", () => {
    expect(filterAddProjectHosts(hosts, " BUILD ").map((item) => item.serverId)).toEqual([
      "srv-build",
    ]);
    expect(filterAddProjectHosts(hosts, "srv-st").map((item) => item.label)).toEqual([
      "Studio Mac",
    ]);
    expect(filterAddProjectHosts(hosts, "nothing")).toEqual([]);
  });
});

describe("buildAddProjectMethods", () => {
  it("offers every way to add a project on a fully capable host", () => {
    expect(buildAddProjectMethods(host())).toEqual([
      {
        id: "directory-search",
        label: "Search for directory",
        description: "Find a directory on Studio Mac",
      },
      {
        id: "browse",
        label: "Browse",
        description: "Choose or create a directory in Finder",
      },
      {
        id: "github",
        label: "Clone from GitHub",
        description: "Search projects available to your GitHub account",
        disabled: false,
      },
      {
        id: "new-directory",
        label: "New directory",
        description: "Create an empty directory on Studio Mac",
        disabled: false,
      },
    ]);
  });

  it("omits browsing where the host has no file picker", () => {
    expect(buildAddProjectMethods(host({ canBrowse: false })).map((method) => method.id)).toEqual([
      "directory-search",
      "github",
      "new-directory",
    ]);
  });

  it("keeps unsupported methods listed but disabled, with an upgrade hint", () => {
    const methods = buildAddProjectMethods(
      host({ canCloneGithubRepositories: false, canCreateDirectory: false }),
    );

    expect(methods.find((method) => method.id === "github")).toMatchObject({
      disabled: true,
      description: "Update this host to clone GitHub repositories",
    });
    expect(methods.find((method) => method.id === "new-directory")).toMatchObject({
      disabled: true,
      description: "Update this host to create directories",
    });
  });

  it("asks for a URL when the host can clone but not search GitHub", () => {
    const github = buildAddProjectMethods(host({ canSearchGithubRepositories: false })).find(
      (method) => method.id === "github",
    );
    expect(github).toMatchObject({
      disabled: false,
      description: "Enter a GitHub URL or owner/repo",
    });
  });

  it("offers nothing on a host that cannot add projects", () => {
    expect(buildAddProjectMethods(host({ canAddProject: false }))).toEqual([]);
  });
});

describe("addProjectMethodEmptyText", () => {
  it("blames the host only when it is known to be too old", () => {
    expect(addProjectMethodEmptyText(host({ canAddProject: false }))).toBe(
      "Update the host to use Add Project.",
    );
    expect(addProjectMethodEmptyText(host())).toBe("No matching options");
    expect(addProjectMethodEmptyText(null)).toBe("No matching options");
  });
});

describe("path helpers", () => {
  it("takes the last segment of POSIX and Windows paths", () => {
    expect(pathBaseName("/home/dev/ait/")).toBe("ait");
    expect(pathBaseName("C:\\code\\ait\\\\")).toBe("ait");
    expect(pathBaseName("ait")).toBe("ait");
  });

  it("finds the parent directory, keeping the root and reporting none for a bare name", () => {
    expect(parentDirectory("/home/dev/ait/")).toBe("/home/dev");
    expect(parentDirectory("/ait")).toBe("/");
    expect(parentDirectory("C:\\code\\ait")).toBe("C:\\code");
    expect(parentDirectory("ait")).toBeNull();
  });

  it("joins with the separator the parent already uses", () => {
    expect(joinDirectoryPath("/home/dev/", "ait")).toBe("/home/dev/ait");
    expect(joinDirectoryPath("C:\\code\\", "ait")).toBe("C:\\code\\ait");
    expect(joinDirectoryPath("C:/code", "ait")).toBe("C:/code/ait");
    expect(joinDirectoryPath("~", "ait")).toBe("~/ait");
  });

  it("suggests the parents of existing projects first, then common roots, without repeats", () => {
    expect(
      buildSuggestedParentDirectories(["/home/dev/src/ait", "/home/dev/src/web", "~/dev/app", "x"]),
    ).toEqual(["/home/dev/src", "~/dev", "~/Developer", "~/src", "~/projects", "~/workspace", "~"]);
  });
});

describe("buildManualGithubRepositoryChoices", () => {
  it("offers nothing for a blank query or text that is not a repository", () => {
    expect(buildManualGithubRepositoryChoices("   ")).toEqual([]);
    expect(buildManualGithubRepositoryChoices("just words")).toEqual([]);
    expect(buildManualGithubRepositoryChoices("a/b/c")).toEqual([]);
  });

  it("offers owner/repo shorthand over both HTTPS and SSH", () => {
    expect(buildManualGithubRepositoryChoices(" ait-app/ait ")).toEqual([
      {
        id: "manual:https:ait-app/ait",
        nameWithOwner: "ait-app/ait",
        cloneUrl: "ait-app/ait",
        cloneProtocol: "https",
        description: "Clone owner/repo via HTTPS",
        updatedAt: null,
      },
      {
        id: "manual:ssh:ait-app/ait",
        nameWithOwner: "ait-app/ait",
        cloneUrl: "ait-app/ait",
        cloneProtocol: "ssh",
        description: "Clone owner/repo via SSH",
        updatedAt: null,
      },
    ]);
  });

  it("clones a complete GitHub URL as given, named by owner and repository", () => {
    const url = "https://github.com/ait-app/ait.git";
    expect(buildManualGithubRepositoryChoices(url)).toEqual([
      {
        id: `manual:${url}`,
        nameWithOwner: "ait-app/ait",
        cloneUrl: url,
        description: "Clone this repository URL",
        updatedAt: null,
      },
    ]);
  });

  it("names a non-GitHub remote after its repository directory", () => {
    const [choice] = buildManualGithubRepositoryChoices("git@git.example.com:team/tools.git");
    expect(choice).toMatchObject({
      cloneUrl: "git@git.example.com:team/tools.git",
      nameWithOwner: "tools",
    });
  });
});

describe("buildCloneLocationOptions", () => {
  it("shows where the clone would land under each parent", () => {
    expect(
      buildCloneLocationOptions({
        parents: ["~/dev", "/srv/code/"],
        repositoryName: "ait",
        existingPaths: [],
      }),
    ).toEqual([
      {
        id: "~/dev",
        path: "~/dev",
        displayPath: "~/dev/ait",
        secondaryText: "Parent directory: ~/dev",
        disabled: false,
      },
      {
        id: "/srv/code/",
        path: "/srv/code/",
        displayPath: "/srv/code/ait",
        secondaryText: "Parent directory: /srv/code/",
        disabled: false,
      },
    ]);
  });

  it("disables a destination that already exists, however the path is spelled", () => {
    const options = buildCloneLocationOptions({
      parents: ["~/dev", "C:\\Code", "/srv/code"],
      repositoryName: "ait",
      existingPaths: ["/home/sam/dev/ait/", "c:/code/AIT"],
    });

    expect(options.map((option) => [option.displayPath, option.disabled])).toEqual([
      ["~/dev/ait", true],
      ["C:\\Code\\ait", true],
      ["/srv/code/ait", false],
    ]);
    expect(options[0]!.secondaryText).toBe("Already exists");
  });

  it("lists parents that lead to the same destination once", () => {
    const options = buildCloneLocationOptions({
      parents: ["/home/sam/dev", "~/dev", "/home/sam/dev/"],
      repositoryName: "ait",
      existingPaths: [],
    });
    expect(options.map((option) => option.id)).toEqual(["/home/sam/dev"]);
  });
});
