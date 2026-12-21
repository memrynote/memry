import { describe, expect, it } from "vitest";
import { captureRequest, captureText, NO_ACTIVE_TAB, NOT_A_WEB_PAGE, tabToCapture } from "./capture";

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

describe("tabToCapture", () => {
  const tab = (url: string, active: boolean) => ({ url, active });

  it("takes the first active http(s) tab across windows, past a browser page", () => {
    expect(
      tabToCapture([
        tab("chrome://newtab/", true),
        tab("https://background.example/", false),
        tab("https://example.com/a", true),
        tab("http://example.com/b", true),
      ]),
    ).toEqual({ url: "https://example.com/a" });
  });

  it("fails when no active tab is a web page, and when none is active", () => {
    expect(tabToCapture([tab("chrome://settings", true), tab("https://x.com", false)])).toEqual({
      failure: NOT_A_WEB_PAGE,
    });
    expect(tabToCapture([tab("file:///Users/me/a.html", true)])).toEqual({ failure: NOT_A_WEB_PAGE });
    expect(tabToCapture([tab("https://x.com", false)])).toEqual({ failure: NO_ACTIVE_TAB });
    expect(tabToCapture([])).toEqual({ failure: NO_ACTIVE_TAB });
  });
});
