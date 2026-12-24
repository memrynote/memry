import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { getApplications } from "@raycast/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLE_ID } from "./locate";
import { isSupportedVersion, readiness, vaultState } from "./readiness";
import { cliBinary, fakeApp, sandbox, script, tempDir } from "./test-support";

vi.mock("@raycast/api", () => ({ getApplications: vi.fn(), getPreferenceValues: vi.fn(() => ({})) }));

/** A stub CLI that answers `version` with `version` and `vault list` with `vaults` (JSON). */
function stub(dir: string, version: string, vaults = "[]"): string {
  return script(
    join(dir, "memrynote"),
    `case "$*" in
  *version*) echo '{"version":"${version}"}' ;;
  *"vault list"*) echo '${vaults}' ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac`,
  );
}

describe("readiness", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
    vi.mocked(getApplications).mockResolvedValue([]);
  });

  it("is not-installed when the CLI Path file is missing", async () => {
    const cliPath = join(dir, "missing");
    expect(await readiness({ cliPath })).toEqual({ state: "not-installed", cliPath });
  });

  it("is not-installed when the CLI Path is not executable", async () => {
    const cliPath = script(join(dir, "memrynote"), "exit 0");
    chmodSync(cliPath, 0o644);
    expect(await readiness({ cliPath })).toEqual({ state: "not-installed", cliPath });
  });

  it("throws when `version` fails, so a transient failure is not read as an old app", async () => {
    const cliPath = script(join(dir, "memrynote"), 'echo "database is busy" >&2; exit 1');
    await expect(readiness({ cliPath })).rejects.toThrow(/database is busy/);
  });

  it("is too-old when `version` is older than MIN_APP_VERSION", async () => {
    expect(await readiness({ cliPath: stub(dir, "2026.1211.2") })).toEqual({ state: "too-old" });
  });

  it("is too-old for an Electron app, without running it", async () => {
    const ran = join(dir, "ran");
    const app = fakeApp(dir, `touch "${ran}"; echo '{"version":"2099.101.1"}'`, true);
    vi.mocked(getApplications).mockResolvedValue([{ name: "MemryNote", path: app, bundleId: BUNDLE_ID }]);
    expect(await readiness({})).toEqual({ state: "too-old", app });
    expect(existsSync(ran)).toBe(false);
  });

  it("is ready for a dev build of the app found by bundle id, with one vault", async () => {
    const app = fakeApp(
      dir,
      `case "$*" in *version*) echo '{"version":"0.0.0"}' ;; *) echo '[{"path":"/v","isDefault":false}]' ;; esac`,
    );
    vi.mocked(getApplications).mockResolvedValue([{ name: "MemryNote", path: app, bundleId: BUNDLE_ID }]);
    const result = await readiness({});
    expect(result).toEqual({
      state: "ready",
      cli: { file: join(app, "Contents", "MacOS", "MemryNote"), prefix: ["--cli"], app },
    });
  });

  it("is ambiguous-vault with several vaults and no default", async () => {
    const vaults = '[{"path":"/a","isDefault":false},{"path":"/b","isDefault":false}]';
    expect(await readiness({ cliPath: stub(dir, "2026.1215.0", vaults) })).toEqual({ state: "ambiguous-vault" });
  });

  it("is no-vault when the Vault preference is not a vault", async () => {
    const vault = join(dir, "folder");
    mkdirSync(vault);
    expect(await readiness({ cliPath: stub(dir, "2026.1215.0"), vault })).toEqual({ state: "no-vault", vault });
  });

  it("is no-vault against the real CLI with an empty vault registry, and ready with a sandbox vault", async () => {
    const { vault } = sandbox();
    const cliPath = cliBinary();
    expect(await readiness({ cliPath })).toEqual({ state: "no-vault" });
    expect(await readiness({ cliPath, vault })).toEqual({ state: "ready", cli: { file: cliPath, prefix: [] } });
  });
});

describe("vaultState", () => {
  it("follows the CLI's default vault resolution", () => {
    expect(vaultState([])).toBe("no-vault");
    expect(vaultState([{ path: "/a", isDefault: false }])).toBe("ready");
    expect(
      vaultState([
        { path: "/a", isDefault: false },
        { path: "/b", isDefault: true },
      ]),
    ).toBe("ready");
    expect(
      vaultState([
        { path: "/a", isDefault: false },
        { path: "/b", isDefault: false },
      ]),
    ).toBe("ambiguous-vault");
  });
});

describe("isSupportedVersion", () => {
  it("compares dotted numeric segments and passes 0.x dev builds", () => {
    expect(isSupportedVersion("2026.1215.0")).toBe(true);
    expect(isSupportedVersion("2026.1215.3")).toBe(true);
    expect(isSupportedVersion("2027.101.1")).toBe(true);
    expect(isSupportedVersion("2026.1214.9")).toBe(false);
    expect(isSupportedVersion("2026.1211.2")).toBe(false);
    expect(isSupportedVersion("0.0.0")).toBe(true);
    expect(isSupportedVersion("")).toBe(false);
    expect(isSupportedVersion("2026.1215.0-beta")).toBe(false);
  });
});
