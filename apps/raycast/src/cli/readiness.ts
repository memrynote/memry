import { existsSync } from "node:fs";
import { join } from "node:path";
import { isElectronApp, locate } from "./locate";
import type { Cli } from "./locate";
import { invalidateReadinessCache, readCachedReadiness, writeCachedReadiness } from "./readiness-cache";
import { execMemry, MemryCliError, preferences } from "./run";
import type { MemryPreferences } from "./run";

export { invalidateReadinessCache };

/**
 * The oldest app the extension runs. Release versions are `YYYY.MDD.n` (`scripts/release/version-config.mjs`);
 * the `version` command (#4862) merged on 2026-12-15, so every release that answers it is this or newer.
 * The real gate is that `version` answers: no Electron build has it, and `execMemry` refuses an
 * Electron app without running it.
 */
export const MIN_APP_VERSION = "2026.1215.0";

export const DOWNLOAD_URL = "https://memrynote.com/download/desktop";

export type Readiness =
  | { state: "ready"; cli: Cli }
  | { state: "not-installed"; cliPath?: string }
  | { state: "too-old"; app?: string }
  | { state: "no-vault"; app?: string; vault?: string }
  | { state: "ambiguous-vault" };

/** One registry entry of `vault list --json` (`crates/memrynote-cli/src/registry.rs` `cli_vault`). */
type StoredVault = { path: string; isDefault: boolean };

/**
 * Synchronously returns a validated cached `ready` state when the binary, optional shim target,
 * preferences, and vault/registry file match what was last verified on disk. Returns `undefined`
 * on any miss or change so the caller falls through to `readiness()`.
 */
export function cachedReadiness(prefs: MemryPreferences = preferences()): { state: "ready"; cli: Cli } | undefined {
  return readCachedReadiness(prefs, isSupportedVersion);
}

/**
 * Resolves the state before a command's first call, from `version` and `vault list`, neither of
 * which opens a vault. `too-old` is only the Electron refusal or a version older than
 * `MIN_APP_VERSION`; any other failure throws, so a transient one never reads as "Update MemryNote"
 * (every caller shows a thrown error as its failure). Never matches error text.
 */
export async function readiness(prefs: MemryPreferences = preferences()): Promise<Readiness> {
  const cached = cachedReadiness(prefs);
  if (cached) return cached;

  const located = await locate(prefs.cliPath);
  if (located.kind === "missing-cli-path") {
    invalidateReadinessCache();
    return { state: "not-installed", cliPath: located.path };
  }
  if (located.kind === "none") {
    invalidateReadinessCache();
    return { state: "not-installed" };
  }
  const { cli } = located;
  let version: string | undefined;
  try {
    version = versionOf(await execMemry(cli, ["version"]));
  } catch (error) {
    invalidateReadinessCache();
    if (error instanceof MemryCliError && error.notRunnable) return { state: "not-installed", cliPath: prefs.cliPath };
    // An Electron app lands here without running: `execMemry` refuses it.
    if (cli.app && isElectronApp(cli.app)) return { state: "too-old", app: cli.app };
    throw error;
  }
  if (!version || !isSupportedVersion(version)) {
    invalidateReadinessCache();
    return { state: "too-old", app: cli.app };
  }
  if (prefs.vault) {
    // Any command initialises a vault in a folder that has none, so a wrong folder is refused here.
    if (!existsSync(join(prefs.vault, ".memry"))) {
      invalidateReadinessCache();
      return { state: "no-vault", app: cli.app, vault: prefs.vault };
    }
    writeCachedReadiness(prefs, cli, version);
    return { state: "ready", cli };
  }
  const state = vaultState(parseVaults(await execMemry(cli, ["vault", "list"])));
  if (state === "ready") {
    writeCachedReadiness(prefs, cli, version);
    return { state, cli };
  }
  invalidateReadinessCache();
  return state === "no-vault" ? { state, app: cli.app } : { state };
}

/** `resolve_default_vault_path` (`crates/memrynote-cli/src/registry.rs`): the default, else the only vault. */
export function vaultState(vaults: StoredVault[]): "ready" | "no-vault" | "ambiguous-vault" {
  if (vaults.length === 0) return "no-vault";
  if (vaults.length === 1 || vaults.some((vault) => vault.isDefault)) return "ready";
  return "ambiguous-vault";
}

/**
 * True when `version` is at least `MIN_APP_VERSION`, compared by dotted numeric segments. A `0.x`
 * version is an unstamped dev build or the crate's test binary, which carries the current CLI.
 */
export function isSupportedVersion(version: string): boolean {
  if (!/^\d+(\.\d+)*$/.test(version)) return false;
  const parts = version.split(".").map(Number);
  if (parts[0] === 0) return true;
  const min = MIN_APP_VERSION.split(".").map(Number);
  for (let i = 0; i < min.length; i++) {
    const part = parts[i] ?? 0;
    if (part !== min[i]) return part > min[i];
  }
  return true;
}

function versionOf(output: unknown): string | undefined {
  if (typeof output !== "object" || output === null) return undefined;
  const { version } = output as { version?: unknown };
  return typeof version === "string" ? version : undefined;
}

function parseVaults(output: unknown): StoredVault[] {
  if (!Array.isArray(output)) throw new MemryCliError("MemryNote returned an unexpected vault list");
  return output.map((entry: unknown) => {
    const { path, isDefault } = (entry ?? {}) as { path?: unknown; isDefault?: unknown };
    if (typeof path !== "string") throw new MemryCliError("MemryNote returned a vault without a path");
    return { path, isDefault: isDefault === true };
  });
}
