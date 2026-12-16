import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { getApplications } from "@raycast/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLE_ID, locate, shimTarget } from "./locate";
import { fakeApp, script, tempDir } from "./test-support";

vi.mock("@raycast/api", () => ({ getApplications: vi.fn() }));

const applications = vi.mocked(getApplications);
/** A shim as the app writes it, after the shebang `script` adds. */
const shim = (target: string) => `# Memry terminal command shim\nexec "${target}" --cli "$@"`;

describe("locate", () => {
  let dir: string;
  let shims: string;
  beforeEach(() => {
    dir = tempDir();
    shims = join(dir, "bin");
    mkdirSync(shims);
    applications.mockResolvedValue([]);
  });

  it("reports a CLI Path that does not exist, without falling back", async () => {
    const app = fakeApp(dir, "exit 0");
    applications.mockResolvedValue([{ name: "MemryNote", path: app, bundleId: BUNDLE_ID }]);
    const missing = join(dir, "nothing-here");
    expect(await locate(missing, [shims])).toEqual({ kind: "missing-cli-path", path: missing });
  });

  it("runs an app bundle or its binary in the CLI Path with --cli, and any other file as it is", async () => {
    const app = fakeApp(dir, "exit 0");
    const binary = join(app, "Contents", "MacOS", "MemryNote");
    const found = { kind: "found", cli: { file: binary, prefix: ["--cli"], app } };
    expect(await locate(app, [shims])).toEqual(found);
    expect(await locate(binary, [shims])).toEqual(found);
    const cli = script(join(dir, "memrynote-cli"), "exit 0");
    expect(await locate(cli, [shims])).toEqual({ kind: "found", cli: { file: cli, prefix: [] } });
  });

  it("finds the app by bundle id before a shim, and prefers a Tauri build to an Electron one", async () => {
    const electron = fakeApp(join(dir, "old"), "exit 0", true);
    const tauri = fakeApp(join(dir, "new"), "exit 0");
    script(join(shims, "memrynote"), "exit 0");
    applications.mockResolvedValue([
      { name: "MemryNote", path: electron, bundleId: BUNDLE_ID },
      { name: "Other", path: join(dir, "Other.app"), bundleId: "com.example.other" },
      { name: "MemryNote", path: tauri, bundleId: BUNDLE_ID },
    ]);
    const located = await locate(undefined, [shims]);
    expect(located).toEqual({
      kind: "found",
      cli: { file: join(tauri, "Contents", "MacOS", "MemryNote"), prefix: ["--cli"], app: tauri },
    });
  });

  it("uses a shim when no app is found and reads the app it runs", async () => {
    const app = fakeApp(dir, "exit 0");
    const target = join(app, "Contents", "MacOS", "MemryNote");
    const path = script(join(shims, "memrynote"), shim(target));
    expect(await locate(undefined, [join(dir, "empty"), shims])).toEqual({
      kind: "found",
      cli: { file: path, prefix: [], app },
    });
  });

  it("skips a shim whose target is gone", async () => {
    script(join(shims, "memrynote"), shim("/tmp/deleted/MemryNote.app/Contents/MacOS/MemryNote"));
    expect(await locate(undefined, [shims])).toEqual({ kind: "none" });
  });

  it("unescapes the shim target as the app escaped it", () => {
    expect(shimTarget(shim('/Apps/My \\"Memry\\" \\$x.app/Contents/MacOS/MemryNote'))).toBe(
      '/Apps/My "Memry" $x.app/Contents/MacOS/MemryNote',
    );
    expect(shimTarget("#!/bin/sh\necho hi\n")).toBeUndefined();
  });
});
