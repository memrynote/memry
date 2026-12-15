import { join } from "node:path";
import { getApplications, getPreferenceValues } from "@raycast/api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { captureRequest } from "../capture";
import { BUNDLE_ID } from "./locate";
import { readiness } from "./readiness";
import { execMemry, MemryCliError, runMemry } from "./run";
import { cliBinary, fakeApp, sandbox, script, tempDir } from "./test-support";

vi.mock("@raycast/api", () => ({ getApplications: vi.fn(async () => []), getPreferenceValues: vi.fn() }));

type InboxItem = { id: string; type: string; content: string; sourceUrl?: string | null };

/** The process boundary through the real `memrynote-cli` binary and a sandbox vault. */
describe("runMemry against the real CLI", () => {
  let vault: string;
  beforeAll(() => {
    ({ vault } = sandbox());
    vi.mocked(getPreferenceValues).mockReturnValue({ cliPath: cliBinary(), vault });
  });

  const inbox = async () => ((await runMemry(["inbox", "list"])) as { items: InboxItem[] }).items;

  it("captures text that looks like flags byte for byte", async () => {
    const text = '--json --vault /elsewhere true\n  "quoted" ünïcode 🙂 \\ $HOME `x`\n';
    const { args, input } = captureRequest(text);
    expect(args).toEqual(["inbox", "capture"]);
    const item = (await runMemry(args, input)) as InboxItem;
    const listed = (await inbox()).find((entry) => entry.id === item.id);
    expect(listed?.content).toBe(text);
  });

  it("captures a single URL as a link", async () => {
    const { args, input } = captureRequest("  https://example.com/a?b=c  ");
    const item = (await runMemry(args, input)) as InboxItem;
    const listed = (await inbox()).find((entry) => entry.id === item.id);
    expect(listed?.type).toBe("link");
    expect(listed?.sourceUrl).toBe("https://example.com/a?b=c");
  });

  it("captures through the app found by bundle id, with no CLI Path and no shim", async () => {
    // The app binary takes `--cli` first, as `memrynote_cli::headless_args` reads it.
    const app = fakeApp(tempDir(), `[ "$1" = --cli ] || exit 3; shift; exec "${cliBinary()}" "$@"`);
    vi.mocked(getApplications).mockResolvedValue([{ name: "MemryNote", path: app, bundleId: BUNDLE_ID }]);
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
    try {
      expect((await readiness()).state).toBe("ready");
      const { args, input } = captureRequest("from the app");
      const item = (await runMemry(args, input)) as InboxItem;
      expect((await inbox()).find((entry) => entry.id === item.id)?.content).toBe("from the app");
    } finally {
      vi.mocked(getApplications).mockResolvedValue([]);
      vi.mocked(getPreferenceValues).mockReturnValue({ cliPath: cliBinary(), vault });
    }
  });

  it("throws the CLI's stderr message on failure", async () => {
    await expect(runMemry(["inbox", "nope"])).rejects.toThrow(MemryCliError);
    await expect(runMemry(["inbox", "nope"])).rejects.toThrow(/Usage: memrynote/);
  });
});

describe("execMemry", () => {
  it("passes --vault, --json and --stdin-json in order, and the input on stdin", async () => {
    const dir = tempDir();
    const cli = script(join(dir, "echo-args"), `printf '{"argv":"%s","stdin":' "$*"; cat; printf '}'`);
    const output = await execMemry({ file: cli, prefix: ["--cli"] }, ["inbox", "capture"], {
      vault: "/v",
      input: { positionals: ["--x"] },
    });
    expect(output).toEqual({
      argv: "--cli --vault /v --json --stdin-json inbox capture",
      stdin: { positionals: ["--x"] },
    });
  });

  it("reports a file that cannot run as not runnable", async () => {
    const run = execMemry({ file: join(tempDir(), "missing"), prefix: [] }, ["version"]);
    await expect(run).rejects.toThrow(MemryCliError);
    await expect(run).rejects.toMatchObject({ notRunnable: true });
  });

  it("refuses output that is not JSON", async () => {
    const cli = script(join(tempDir(), "text"), "echo hello");
    await expect(execMemry({ file: cli, prefix: [] }, ["version"])).rejects.toThrow(/not JSON/);
  });
});
