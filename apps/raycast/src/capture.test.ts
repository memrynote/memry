import { describe, expect, it } from "vitest";
import { captureRequest, captureText } from "./capture";

describe("captureText", () => {
  it("takes the argument first, then the selection, never whitespace", async () => {
    const selection = async () => "selected";
    expect(await captureText("typed", selection)).toBe("typed");
    expect(await captureText("", selection)).toBe("selected");
    expect(await captureText("  ", selection)).toBe("selected");
    expect(await captureText(undefined, async () => " \n")).toBeUndefined();
  });

  it("is nothing when there is no selection", async () => {
    expect(await captureText("", () => Promise.reject(new Error("no selection")))).toBeUndefined();
  });
});

describe("captureRequest", () => {
  it("captures exactly one http(s) URL as a link", () => {
    expect(captureRequest(" https://example.com/x \n")).toEqual({
      args: ["inbox", "capture-link"],
      input: { positionals: ["https://example.com/x"] },
    });
    expect(captureRequest("HTTP://example.com").args).toEqual(["inbox", "capture-link"]);
  });

  it("captures anything else as text, unchanged", () => {
    for (const text of [
      "see https://example.com",
      "https://a.com https://b.com",
      "ftp://x",
      "memry://note/1",
      " hi ",
    ]) {
      expect(captureRequest(text)).toEqual({ args: ["inbox", "capture"], input: { positionals: [text] } });
    }
  });
});
