import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { createElement, Fragment } from "react";
import type { ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { LaunchType } from "@raycast/api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import append from "./append-to-journal";
import * as runner from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { localDate } from "./dates";
import * as journal from "./journal";
import OpenJournal from "./open-journal";

const host = vi.hoisted(() => ({
  prefs: { cliPath: "", vault: "" },
  hud: vi.fn(),
  toast: vi.fn(),
  pop: vi.fn(),
  cache: new Map<string, string>(),
}));

type Submit = (values: { text: string }) => Promise<boolean>;
let submit: Submit;
let target: ReactElement;

vi.mock("@raycast/api", () => {
  function Action({ title, onAction }: { title: string; onAction: () => void }) {
    return createElement("button", { onClick: onAction }, title);
  }
  return {
    environment: { launchType: "user" },
    LaunchType: { UserInitiated: "user", Background: "background" },
    getPreferenceValues: () => host.prefs,
    getSelectedText: vi.fn(),
    useNavigation: () => ({ pop: host.pop }),
    showHUD: host.hud,
    showToast: host.toast,
    Toast: { Style: { Success: "success", Failure: "failure" } },
    Cache: class {
      get = host.cache.get.bind(host.cache);
      set = host.cache.set.bind(host.cache);
      subscribe = () => () => undefined;
    },
    Icon: {},
    Keyboard: { Shortcut: { Common: {} } },
    openExtensionPreferences: vi.fn(),
    Detail: ({ markdown, actions }: { markdown: string; actions: ReactElement }) =>
      createElement("article", null, markdown, actions),
    Form: Object.assign(({ actions }: { actions: ReactElement }) => actions, { TextArea: "textarea" }),
    ActionPanel: Fragment,
    Action: Object.assign(Action, {
      Push: (props: { title: string; target: ReactElement }) => {
        target = props.target;
        return props.title;
      },
      CopyToClipboard: ({ title, content }: { title: string; content: string }) =>
        createElement("button", { value: content }, title),
      SubmitForm: (props: { title: string; onSubmit: Submit }) => {
        submit = props.onSubmit;
        return props.title;
      },
    }),
  };
});

const cli = { file: cliBinary(), prefix: [] };
const { window } = new JSDOM();
vi.stubGlobal("window", window);
const page = window.document.createElement("main");
const form = window.document.createElement("section");
let view: Root;
let pushed: Root;

beforeEach(() => {
  vi.resetAllMocks();
  host.cache.clear();
  host.prefs = { cliPath: cli.file, vault: sandbox().vault };
  view = createRoot(page);
  pushed = createRoot(form);
});

afterEach(() => {
  view.unmount();
  pushed.unmount();
  vi.restoreAllMocks();
});

function waitForPage(text: string) {
  return vi.waitFor(() => expect(page.textContent).toContain(text), { timeout: 10000 });
}

function launch() {
  flushSync(() => view.render(createElement(OpenJournal)));
}

async function openForm() {
  launch();
  await waitForPage("Append to Entry");
  flushSync(() => pushed.render(target));
}

function defaultVaults() {
  const a = host.prefs.vault;
  const { vault: b, appData } = sandbox();
  host.prefs.vault = "";
  function activate(path: string) {
    writeFileSync(
      join(appData, "memry-config.json"),
      JSON.stringify({ vaults: [{ path, name: "test", isDefault: true }] }),
    );
  }
  activate(a);
  return () => activate(b);
}

function delayRead() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = runner.runMemry;
  let finished!: () => void;
  const fetched = new Promise<void>((resolve) => {
    finished = resolve;
  });
  vi.spyOn(runner, "runMemry").mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    finished();
    await gate;
    return result;
  });
  return { fetched, release };
}

it("never renders or offers Copy from a previous default vault while the same day loads", async () => {
  const switchVault = defaultVaults();
  await journal.appendToToday(cli, "private A");
  launch();
  await waitForPage("Copy as Markdown");
  expect(page.querySelector("button[value]")?.getAttribute("value")).toContain("private A");
  view.unmount();
  view = createRoot(page);
  switchVault();
  const { fetched, release } = delayRead();
  launch();
  await fetched;
  expect.soft(page.textContent).not.toContain("private A");
  expect.soft(page.textContent).not.toContain("Copy as Markdown");
  release();
  await waitForPage("No entry");
});

it("discards a read when the default vault changes in flight", async () => {
  const switchVault = defaultVaults();
  await journal.appendToToday(cli, "private A");
  const { fetched, release } = delayRead();
  launch();
  await fetched;
  switchVault();
  release();
  await waitForPage("active vault changed");
  expect(page.textContent).not.toContain("private A");
  expect(page.textContent).not.toContain("Copy as Markdown");
});

it("clears the body and Copy immediately on date and preference changes", async () => {
  await journal.appendToToday(cli, "private A");
  launch();
  await waitForPage("Copy as Markdown");
  const previous = Array.from(page.querySelectorAll("button")).find((b) => b.textContent === "Previous Day");
  flushSync(() => previous!.click());
  expect(page.textContent).not.toContain("private A");
  expect(page.textContent).not.toContain("Copy as Markdown");
  await waitForPage("No entry");
  flushSync(() =>
    Array.from(page.querySelectorAll("button"))
      .find((b) => b.textContent === "Go to Today")!
      .click(),
  );
  await waitForPage("Copy as Markdown");
  host.prefs.vault = sandbox().vault;
  launch();
  expect(page.textContent).not.toContain("private A");
  expect(page.textContent).not.toContain("Copy as Markdown");
  await waitForPage("No entry");
});

it("persists one paragraph and pops once for overlapping submissions", async () => {
  await openForm();
  await Promise.all([submit({ text: "once" }), submit({ text: "once" })]);
  expect.soft((await journal.getEntry(cli, localDate()))?.content).toBe("once\n");
  expect(host.pop).toHaveBeenCalledTimes(1);
  await waitForPage("once");
});

it("allows a retry after a rejected write", async () => {
  await openForm();
  vi.spyOn(runner, "runMemry").mockRejectedValueOnce(new Error("busy"));
  expect(await submit({ text: "once" })).toBe(false);
  expect(host.pop).not.toHaveBeenCalled();
  await submit({ text: "once" });
  expect((await journal.getEntry(cli, localDate()))?.content).toBe("once\n");
});

it("reports the saved append when the HUD fails", async () => {
  host.hud.mockRejectedValueOnce(new Error("HUD unavailable"));
  await append({ arguments: { text: "once" }, launchType: LaunchType.UserInitiated });
  expect((await journal.getEntry(cli, localDate()))?.content).toBe("once\n");
  expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Added to Journal" }));
});

it("does not offer another write if navigation fails after saving", async () => {
  host.pop.mockImplementationOnce(() => {
    throw new Error("navigation unavailable");
  });
  await openForm();
  await submit({ text: "once" });
  await vi.waitFor(() => expect(form.textContent).toContain("Added to Journal"));
  expect(form.textContent).not.toContain("Append to Entry");
  await submit({ text: "once" });
  expect((await journal.getEntry(cli, localDate()))?.content).toBe("once\n");
});

it("keeps a committed write final when refresh and confirmation fail", async () => {
  await openForm();
  vi.spyOn(runner, "execMemry").mockRejectedValueOnce(new Error("refresh unavailable"));
  host.toast.mockRejectedValue(new Error("toast unavailable"));
  await submit({ text: "once" });
  expect(host.pop).toHaveBeenCalledTimes(1);
  expect(host.toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Added to Journal", message: "Reopen Journal to see the saved entry." }),
  );
  expect(host.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Could not add to the entry" }));
  expect((await journal.getEntry(cli, localDate()))?.content).toBe("once\n");
});
