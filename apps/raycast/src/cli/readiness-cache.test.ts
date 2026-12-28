import { chmodSync, mkdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getApplications } from "@raycast/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLE_ID } from "./locate";
import { cachedReadiness, invalidateReadinessCache, readiness } from "./readiness";
import { readDefaultVaultFromRegistry } from "./readiness-cache";
import { execMemry } from "./run";
import { fakeApp, script, tempDir } from "./test-support";

const cacheMap = vi.hoisted(() => new Map<string, string>());

vi.mock("@raycast/api", () => ({
  getApplications: vi.fn(async () => []),
  getPreferenceValues: vi.fn(() => ({})),
  Cache: class {
    get = (key: string) => cacheMap.get(key);
    set = (key: string, value: string) => {
      cacheMap.set(key, value);
    };
    remove = (key: string) => cacheMap.delete(key);
  },
}));

const shimBody = (target: string) => `# Memry terminal command shim\nexec "${target}" --cli "$@"`;

function countingCli(dir: string, version = "2026.1215.0", vaults = '[{"path":"/v","isDefault":true}]') {
  const log = join(dir, "calls.log");
  const bin = script(
    join(dir, "memrynote"),
    [
      `echo "$@" >> "${log}"`,
      'case "$*" in',
      `  *version*) echo '{"version":"${version}"}' ;;`,
      `  *"vault list"*) echo '${vaults}' ;;`,
      `  *) echo '{}' ;;`,
      "esac",
    ].join("\n"),
  );
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { bin, log, calls };
}

function makeVault(dir: string, name = "vault"): string {
  const vault = join(dir, name);
  mkdirSync(join(vault, ".memry"), { recursive: true });
  return vault;
}

describe("readiness cache", () => {
  let dir: string;
  let prevAppData: string | undefined;
  let prevDevice: string | undefined;

  beforeEach(() => {
    dir = tempDir();
    prevAppData = process.env.MEMRY_APP_DATA_DIR;
    prevDevice = process.env.MEMRY_DEVICE;
    process.env.MEMRY_APP_DATA_DIR = join(dir, "appdata");
    mkdirSync(process.env.MEMRY_APP_DATA_DIR, { recursive: true });
    delete process.env.MEMRY_DEVICE;
    cacheMap.clear();
    invalidateReadinessCache();
    vi.mocked(getApplications).mockReset();
    vi.mocked(getApplications).mockResolvedValue([]);
  });

  afterEach(() => {
    invalidateReadinessCache();
    cacheMap.clear();
    if (prevAppData === undefined) delete process.env.MEMRY_APP_DATA_DIR;
    else process.env.MEMRY_APP_DATA_DIR = prevAppData;
    if (prevDevice === undefined) delete process.env.MEMRY_DEVICE;
    else process.env.MEMRY_DEVICE = prevDevice;
  });

  it("serves warm readiness synchronously with 0 spawns and 0 getApplications calls", async () => {
    const vault = makeVault(dir);
    const log = join(dir, "app.log");
    const app = fakeApp(
      dir,
      `echo "$@" >> "${log}"; case "$*" in *version*) echo '{"version":"2026.1215.0"}' ;; *) echo '[]' ;; esac`,
    );
    vi.mocked(getApplications).mockResolvedValue([{ name: "MemryNote", path: app, bundleId: BUNDLE_ID }]);

    const first = await readiness({ vault });
    expect(first).toEqual({
      state: "ready",
      cli: { file: join(app, "Contents", "MacOS", "MemryNote"), prefix: ["--cli"], app },
    });
    expect(vi.mocked(getApplications)).toHaveBeenCalledTimes(1);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);

    // Synchronous hit and async hit both avoid getApplications() and CLI spawns.
    expect(cachedReadiness({ vault })).toEqual(first);
    expect(await readiness({ vault })).toEqual(first);
    expect(vi.mocked(getApplications)).toHaveBeenCalledTimes(1);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("invalidates when the binary is upgraded (mtime/content change) and re-checks version", async () => {
    const vault = makeVault(dir);
    const { bin, calls } = countingCli(dir, "2026.1215.0");

    expect(await readiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });
    expect(calls()).toHaveLength(1);

    // Replace binary with an older version and bump mtime so stat changes reliably even within 1ms.
    script(bin, `echo "$@" >> "${join(dir, "calls.log")}"; echo '{"version":"2026.1211.0"}'`);
    const future = new Date(Date.now() + 5000);
    utimesSync(bin, future, future);

    expect(cachedReadiness({ cliPath: bin, vault })).toBeUndefined();
    expect(await readiness({ cliPath: bin, vault })).toEqual({ state: "too-old" });
    expect(calls()).toHaveLength(2);
  });

  it("invalidates when the binary becomes non-executable or is deleted", async () => {
    const vault = makeVault(dir);
    const { bin } = countingCli(dir);

    expect(await readiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });
    expect(cachedReadiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });

    chmodSync(bin, 0o644);
    expect(cachedReadiness({ cliPath: bin, vault })).toBeUndefined();
    expect(await readiness({ cliPath: bin, vault })).toEqual({ state: "not-installed", cliPath: bin });

    chmodSync(bin, 0o755);
    expect(await readiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });

    unlinkSync(bin);
    expect(cachedReadiness({ cliPath: bin, vault })).toBeUndefined();
    expect(await readiness({ cliPath: bin, vault })).toEqual({ state: "not-installed", cliPath: bin });
  });

  it("invalidates when a Memry shim target binary changes or disappears", async () => {
    const vault = makeVault(dir);
    const app = fakeApp(dir, `shift; echo '{"version":"2026.1215.0"}'`);
    const target = join(app, "Contents", "MacOS", "MemryNote");
    const shim = script(join(dir, "memrynote-shim"), shimBody(target));

    expect(await readiness({ cliPath: shim, vault })).toEqual({
      state: "ready",
      cli: { file: shim, prefix: [], app },
    });
    expect(cachedReadiness({ cliPath: shim, vault })).toMatchObject({ state: "ready" });

    const future = new Date(Date.now() + 5000);
    utimesSync(target, future, future);
    expect(cachedReadiness({ cliPath: shim, vault })).toBeUndefined();

    expect(await readiness({ cliPath: shim, vault })).toMatchObject({ state: "ready" });
    unlinkSync(target);
    expect(cachedReadiness({ cliPath: shim, vault })).toBeUndefined();
    expect(await readiness({ cliPath: shim, vault })).toEqual({ state: "not-installed", cliPath: shim });
  });

  it("invalidates immediately and refuses without running if Electron framework appears in the app bundle", async () => {
    const vault = makeVault(dir);
    const ran = join(dir, "ran");
    const app = fakeApp(dir, `touch "${ran}"; echo '{"version":"2026.1215.0"}'`);
    vi.mocked(getApplications).mockResolvedValue([{ name: "MemryNote", path: app, bundleId: BUNDLE_ID }]);

    expect(await readiness({ vault })).toMatchObject({ state: "ready" });
    unlinkSync(ran);

    mkdirSync(join(app, "Contents", "Frameworks", "Electron Framework.framework"), { recursive: true });
    expect(cachedReadiness({ vault })).toBeUndefined();
    expect(await readiness({ vault })).toEqual({ state: "too-old", app });
    expect(() => readFileSync(ran)).toThrow(/ENOENT/);
  });

  it("invalidates on preference changes or when the vault .memry directory disappears", async () => {
    const vaultA = makeVault(dir, "vault-a");
    const vaultB = makeVault(dir, "vault-b");
    const { bin } = countingCli(dir);

    expect(await readiness({ cliPath: bin, vault: vaultA })).toMatchObject({ state: "ready" });
    expect(cachedReadiness({ cliPath: bin, vault: vaultB })).toBeUndefined();
    expect(cachedReadiness({ cliPath: join(dir, "other"), vault: vaultA })).toBeUndefined();

    rmSync(join(vaultA, ".memry"), { recursive: true });
    expect(cachedReadiness({ cliPath: bin, vault: vaultA })).toBeUndefined();
    expect(await readiness({ cliPath: bin, vault: vaultA })).toEqual({ state: "no-vault", vault: vaultA });
  });

  it("tracks memry-config.json when no Vault preference is set and invalidates on edits or deletion", async () => {
    const configPath = join(process.env.MEMRY_APP_DATA_DIR!, "memry-config.json");
    const vaultA = makeVault(dir, "vault-a");
    const vaultB = makeVault(dir, "vault-b");
    writeFileSync(configPath, JSON.stringify({ vaults: [{ path: vaultA, isDefault: true }] }));

    const log = join(dir, "reg.log");
    const bin = script(
      join(dir, "memrynote"),
      [
        `echo "$@" >> "${log}"`,
        'case "$*" in',
        `  *version*) echo '{"version":"2026.1215.0"}' ;;`,
        `  *"vault list"*) node -e 'const c=JSON.parse(require("fs").readFileSync(process.env.MEMRY_APP_DATA_DIR+"/memry-config.json","utf8")); console.log(JSON.stringify(c.vaults||[]))' ;;`,
        "esac",
      ].join("\n"),
    );

    expect(await readiness({ cliPath: bin })).toMatchObject({ state: "ready" });
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);

    // Warm call hits cache: 0 spawns.
    expect(await readiness({ cliPath: bin })).toMatchObject({ state: "ready" });
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);

    // Editing memry-config.json to ambiguous vaults invalidates immediately.
    writeFileSync(
      configPath,
      JSON.stringify({
        vaults: [
          { path: vaultA, isDefault: false },
          { path: vaultB, isDefault: false },
        ],
      }),
    );
    const future = new Date(Date.now() + 5000);
    utimesSync(configPath, future, future);

    expect(cachedReadiness({ cliPath: bin })).toBeUndefined();
    expect(await readiness({ cliPath: bin })).toEqual({ state: "ambiguous-vault" });
  });

  it("discards corrupted or incompatible cache JSON cleanly and re-probes", async () => {
    const vault = makeVault(dir);
    const { bin, calls } = countingCli(dir);

    for (const bad of ["{not-json", "{}", '{"v":99}', '{"v":1,"cli":{"file":""}}']) {
      cacheMap.set("readiness:v1", bad);
      expect(cachedReadiness({ cliPath: bin, vault })).toBeUndefined();
      expect(cacheMap.has("readiness:v1")).toBe(false);
    }

    expect(await readiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });
    expect(calls()).toHaveLength(1);
    expect(cachedReadiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });
  });

  it("invalidates the readiness cache when execMemry hits ENOENT or a vault readiness error", async () => {
    const vault = makeVault(dir);
    const { bin } = countingCli(dir);
    expect(await readiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });
    expect(cachedReadiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });

    // ENOENT clears the cache.
    await expect(execMemry({ file: join(dir, "missing"), prefix: [] }, ["inbox", "list"])).rejects.toThrow(
      /Cannot run/,
    );
    expect(cachedReadiness({ cliPath: bin, vault })).toBeUndefined();

    // Repopulate, then hit a no-default-vault error.
    expect(await readiness({ cliPath: bin, vault })).toMatchObject({ state: "ready" });
    const failing = script(join(dir, "fail-vault"), 'echo "No default vault configured." >&2; exit 1');
    await expect(execMemry({ file: failing, prefix: [] }, ["inbox", "list"])).rejects.toThrow(/No default vault/);
    expect(cachedReadiness({ cliPath: bin, vault })).toBeUndefined();
  });

  it("fails closed (does not cache) when no memry-config.json exists without a Vault preference", async () => {
    const { bin, calls } = countingCli(dir);
    expect(await readiness({ cliPath: bin })).toMatchObject({ state: "ready" });
    expect(cachedReadiness({ cliPath: bin })).toBeUndefined();
    expect(await readiness({ cliPath: bin })).toMatchObject({ state: "ready" });
    expect(calls()).toHaveLength(4);
  });
});

describe("readDefaultVaultFromRegistry", () => {
  let dir: string;
  let prevAppData: string | undefined;
  let prevDevice: string | undefined;

  beforeEach(() => {
    dir = tempDir();
    prevAppData = process.env.MEMRY_APP_DATA_DIR;
    prevDevice = process.env.MEMRY_DEVICE;
    process.env.MEMRY_APP_DATA_DIR = dir;
    delete process.env.MEMRY_DEVICE;
  });

  afterEach(() => {
    if (prevAppData === undefined) delete process.env.MEMRY_APP_DATA_DIR;
    else process.env.MEMRY_APP_DATA_DIR = prevAppData;
    if (prevDevice === undefined) delete process.env.MEMRY_DEVICE;
    else process.env.MEMRY_DEVICE = prevDevice;
  });

  it("resolves the default vault, else the only vault, and returns undefined when empty, ambiguous, or corrupt", () => {
    const config = join(dir, "memry-config.json");
    expect(readDefaultVaultFromRegistry()).toBeUndefined();

    writeFileSync(config, JSON.stringify({ vaults: [{ path: "/only", isDefault: false }] }));
    expect(readDefaultVaultFromRegistry()).toBe("/only");

    writeFileSync(
      config,
      JSON.stringify({
        vaults: [
          { path: "/a", isDefault: false },
          { path: "/b", isDefault: true },
        ],
      }),
    );
    expect(readDefaultVaultFromRegistry()).toBe("/b");

    writeFileSync(
      config,
      JSON.stringify({
        vaults: [
          { path: "/a", isDefault: false },
          { path: "/b", isDefault: false },
        ],
      }),
    );
    expect(readDefaultVaultFromRegistry()).toBeUndefined();

    writeFileSync(config, "{corrupt");
    expect(readDefaultVaultFromRegistry()).toBeUndefined();

    writeFileSync(config, JSON.stringify({ vaults: [{ path: "/only", isDefault: true }] }));
    delete process.env.MEMRY_APP_DATA_DIR;
    process.env.MEMRY_DEVICE = "dev";
    expect(readDefaultVaultFromRegistry()).toBeUndefined();
  });
});
