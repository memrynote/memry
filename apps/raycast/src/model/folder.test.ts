import { describe, expect, it } from "vitest";
import { parseFolders } from "./folder";
import { goldenOutputs } from "./test-support";

describe("parseFolders", () => {
  it("reads the `folders list` answer the CLI goldens record", () => {
    const [output] = goldenOutputs("expected/notes-folders-read.json", "--json folders list");
    expect(parseFolders(output)).toEqual(["beta", "projects", "projects/sub", "projects/sub/deeper", "zeta"]);
  });

  it("throws on output it cannot show", () => {
    expect(() => parseFolders({ folders: [] })).toThrow(/not a list/);
    expect(() => parseFolders([{ path: "" }])).toThrow(/without a path/);
    expect(parseFolders([{ path: "a", extra: 1 }])).toEqual(["a"]);
  });
});
