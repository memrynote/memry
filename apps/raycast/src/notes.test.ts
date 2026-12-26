import { describe, expect, it, vi } from "vitest";
import { createRequest, DEFAULT_FOLDER, tagList } from "./notes";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

describe("tagList", () => {
  it("splits on commas, trims, drops a leading # and empty tags", () => {
    expect(tagList(" work, #ideas ,, ##deep , ")).toEqual(["work", "ideas", "deep"]);
    expect(tagList("")).toEqual([]);
  });
});

describe("createRequest", () => {
  it("sends the title as a positional and every value on stdin, never in argv", () => {
    expect(createRequest({ title: " --draft ", folder: "projects", tags: "a, b", content: "--yes\nbody" })).toEqual({
      positionals: ["--draft"],
      flags: { content: "--yes\nbody", folder: "projects", tag: ["a", "b"] },
    });
  });

  it("leaves out the default folder, no tags and an empty body", () => {
    expect(createRequest({ title: "Plan", folder: DEFAULT_FOLDER, tags: " , ", content: "" })).toEqual({
      positionals: ["Plan"],
      flags: {},
    });
  });
});
