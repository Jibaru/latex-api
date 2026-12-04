import { describe, expect, it } from "vitest";
import { detectSource, githubRepo, slugFrom } from "../src/commands/links";

describe("links helpers", () => {
  it("derives a slug from a folder name", () => {
    expect(slugFrom("My Thesis_v2")).toBe("my-thesis-v2");
    expect(slugFrom("Tesis — Año 2026")).toBe("tesis-ano-2026");
    expect(slugFrom("!!!")).toBe("document");
  });

  it("reads owner/name from GitHub remotes only", () => {
    expect(githubRepo("git@github.com:ada/thesis.git")).toBe("ada/thesis");
    expect(githubRepo("https://github.com/ada/thesis")).toBe("ada/thesis");
    expect(githubRepo("https://gitlab.com/ada/thesis.git")).toBeUndefined();
    expect(githubRepo(undefined)).toBeUndefined();
  });

  it("uses GitHub Actions variables when running in a workflow", () => {
    const source = detectSource(".", {
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: "ada/thesis",
      GITHUB_SHA: "4f2c1e9",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_RUN_ID: "42",
    });
    expect(source).toEqual({
      repo: "ada/thesis",
      commit: "4f2c1e9",
      ref: "refs/heads/main",
      url: "https://github.com/ada/thesis/actions/runs/42",
    });
  });
});
