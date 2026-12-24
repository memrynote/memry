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
  push: vi.fn(),
  copy: vi.fn(),
  open: vi.fn(),
  cache: new Map<string, string>(),
}));

type Submit = (values: { text: string }) => Promise<boolean>;
let submit: Submit;
let editDraft: (text: string) => void;

vi.mock("@raycast/api", () => {
  function Action({ title, onAction }: { title: string; onAction: () => void }) {
    return createElement("button", { onClick: onAction }, title);
  }
  return {
    environment: { launchType: "user" },
    LaunchType: { UserInitiated: "user", Background: "background" },
    getPreferenceValues: () => host.prefs,
    getSelectedText: vi.fn(),
    useNavigation: () => ({ pop: host.pop, push: host.push }),
    Clipboard: { copy: host.copy },
    open: host.open,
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
    Form: Object.assign(
      ({ actions, children }: { actions: ReactElement; children: ReactElement }) =>
        createElement(Fragment, null, actions, children),
      {
        TextArea: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => {
          editDraft = onChange;
          return createElement("textarea", { value: value ?? "", readOnly: true });
        },
      },
    ),
    ActionPanel: Fragment,
    Action: Object.assign(Action, {
      Push: (props: { title: string; target: ReactElement }) => {
        return createElement("button", { onClick: () => host.push(props.target, () => undefined) }, props.title);
      },
      CopyToClipboard: ({ title, content }: { title: string; content: string }) =>
        createElement("button", { onClick: () => host.copy(content) }, title),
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
  host.push.mockImplementation((target: ReactElement) => flushSync(() => pushed.render(target)));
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

function click(title: string) {
  const button = Array.from(page.querySelectorAll("button")).find((b) => b.textContent === title);
  if (!button) throw new Error(`Missing action: ${title}`);
  flushSync(() => button.click());
}

async function openForm() {
  launch();
  await waitForPage("Append to Entry");
  click("Append to Entry");
  await vi.waitFor(() => expect(form.textContent).toContain("Append to Entry"), { timeout: 10000 });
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
  const { switchVault } = await twoVaults(false);
  launch();
  await waitForPage("Copy as Markdown");
  click("Copy as Markdown");
  await vi.waitFor(() => expect(host.copy).toHaveBeenCalledWith("private A\n"), { timeout: 10000 });
  view.unmount();
  view = createRoot(page);
  await switchVault();
  const { fetched, release } = delayRead();
  launch();
  await fetched;
  expect.soft(page.textContent).not.toContain("private A");
  expect.soft(page.textContent).not.toContain("Copy as Markdown");
  release();
  await waitForPage("No entry");
});

it("discards a read when the default vault changes in flight", async () => {
  const { switchVault } = await twoVaults(false);
  const { fetched, release } = delayRead();
  launch();
  await fetched;
  await switchVault();
  release();
  await waitForPage("active vault changed");
  expect(page.textContent).not.toContain("private A");
  expect(page.textContent).not.toContain("Copy as Markdown");
});

it("clears the body and Copy immediately on date and preference changes", async () => {
  await journal.appendToToday(cli, "private A");
  launch();
  await waitForPage("Copy as Markdown");
  click("Previous Day");
  expect(page.textContent).not.toContain("private A");
  expect(page.textContent).not.toContain("Copy as Markdown");
  await waitForPage("No entry");
  click("Go to Today");
  await waitForPage("Copy as Markdown");
  host.prefs.vault = sandbox().vault;
  launch();
  expect(page.textContent).not.toContain("private A");
  expect(page.textContent).not.toContain("Copy as Markdown");
  await waitForPage("No entry");
});

async function twoVaults(explicit: boolean) {
  const a = host.prefs.vault;
  const { vault: b, appData } = sandbox();
  writeFileSync(
    join(appData, "memry-config.json"),
    JSON.stringify({
      vaults: [
        { path: a, name: "A", isDefault: true },
        { path: b, name: "B", isDefault: false },
      ],
    }),
  );
  if (!explicit) host.prefs.vault = "";
  await journal.appendToToday(cli, "private A");
  async function switchVault() {
    if (explicit) host.prefs.vault = b;
    else await runner.execMemry(cli, ["vault", "use", b]);
  }
  async function contents() {
    const read = (vault: string) => runner.execMemry(cli, ["journal", "get", localDate()], { vault });
    return [await read(a), await read(b)];
  }
  return { switchVault, contents };
}

it.each(["default", "preference"])("refuses a mounted draft after a %s vault switch", async (choice) => {
  const { switchVault, contents } = await twoVaults(choice === "preference");
  const before = await contents();
  await openForm();
  flushSync(() => editDraft("A-form"));
  await switchVault();
  const accepted = await submit({ text: "A-form" });
  expect.soft(await contents()).toEqual(before);
  expect.soft(accepted).toBe(false);
  expect.soft(host.pop).not.toHaveBeenCalled();
  expect.soft(form.querySelector("textarea")?.value).toBe("A-form");
  await vi.waitFor(() => expect(page.textContent).not.toContain("private A"));
  expect(page.textContent).not.toContain("Copy as Markdown");
  expect(host.toast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/not saved/i) }));
});

it("keeps a draft when the original vault is unavailable and permits retry after it returns", async () => {
  const { contents } = await twoVaults(true);
  const before = await contents();
  const original = host.prefs.vault;
  await openForm();
  flushSync(() => editDraft("A-form"));
  host.prefs.vault = join(original, "unavailable");
  expect(await submit({ text: "A-form" })).toBe(false);
  expect(await contents()).toEqual(before);
  expect(form.querySelector("textarea")?.value).toBe("A-form");
  expect(host.pop).not.toHaveBeenCalled();
  host.prefs.vault = original;
  await submit({ text: "A-form" });
  expect(await contents()).toEqual([expect.objectContaining({ content: "private A\n\nA-form\n" }), null]);
});

it("pins an accepted form write even if the default switches just before the CLI starts", async () => {
  const { switchVault, contents } = await twoVaults(false);
  await openForm();
  const write = journal.appendToEntry;
  vi.spyOn(journal, "appendToEntry").mockImplementationOnce(async (...args) => {
    await switchVault();
    return write(...args);
  });
  await submit({ text: "A-form" });
  expect(await contents()).toEqual([expect.objectContaining({ content: "private A\n\nA-form\n" }), null]);
  await waitForPage("No entry");
});

it.each(["Copy as Markdown", "Open in MemryNote", "Append to Entry"])(
  "rechecks the vault before %s",
  async (action) => {
    const { switchVault } = await twoVaults(false);
    launch();
    await waitForPage("Copy as Markdown");
    await switchVault();
    click(action);
    await waitForPage("Vault changed or unavailable");
    expect(page.textContent).not.toContain("private A");
    expect(host.push).not.toHaveBeenCalled();
    expect(host.open).not.toHaveBeenCalled();
    expect(host.copy).not.toHaveBeenCalled();
    expect(page.textContent).not.toContain("Copy as Markdown");
  },
);

it("reloads the active day on return from an unsaved form", async () => {
  const { switchVault } = await twoVaults(false);
  await openForm();
  await switchVault();
  const onPop: () => void = host.push.mock.calls[0][1];
  onPop();
  await waitForPage("No entry");
  expect(page.textContent).not.toContain("Copy as Markdown");
});

it("persists one paragraph and pops once for overlapping submissions", async () => {
  await openForm();
  await Promise.all([submit({ text: "once" }), submit({ text: "once" })]);
  expect.soft((await journal.getEntry(cli, localDate())).entry?.content).toBe("once\n");
  expect(host.pop).toHaveBeenCalledTimes(1);
  await waitForPage("once");
});

it("allows a retry after a rejected write", async () => {
  await openForm();
  vi.spyOn(runner, "execMemry").mockRejectedValueOnce(new Error("busy"));
  expect(await submit({ text: "once" })).toBe(false);
  expect(host.pop).not.toHaveBeenCalled();
  await submit({ text: "once" });
  expect((await journal.getEntry(cli, localDate())).entry?.content).toBe("once\n");
});

it("reports the saved append when the HUD fails", async () => {
  host.hud.mockRejectedValueOnce(new Error("HUD unavailable"));
  await append({ arguments: { text: "once" }, launchType: LaunchType.UserInitiated });
  expect((await journal.getEntry(cli, localDate())).entry?.content).toBe("once\n");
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
  expect((await journal.getEntry(cli, localDate())).entry?.content).toBe("once\n");
});

it("keeps a committed write final when refresh and confirmation fail", async () => {
  await openForm();
  const exec = runner.execMemry;
  vi.spyOn(runner, "execMemry").mockImplementationOnce(exec).mockRejectedValueOnce(new Error("refresh unavailable"));
  host.toast.mockRejectedValue(new Error("toast unavailable"));
  await submit({ text: "once" });
  expect(host.pop).toHaveBeenCalledTimes(1);
  expect(host.toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Added to Journal", message: "Reopen Journal to see the saved entry." }),
  );
  expect(host.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Could not add to the entry" }));
  expect((await journal.getEntry(cli, localDate())).entry?.content).toBe("once\n");
});
