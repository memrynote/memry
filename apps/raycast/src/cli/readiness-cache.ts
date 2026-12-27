import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as raycast from "@raycast/api";
import { fields } from "../model/fields";
import { BUNDLE_ID, isElectronApp, readShimTarget } from "./locate";
import type { Cli } from "./locate";
import type { MemryPreferences } from "./run";

const CACHE_KEY = "readiness:v1";
const CACHE_VERSION = 1;

export type FileStamp = {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  mode: number;
};

type CachedEntry = {
  v: typeof CACHE_VERSION;
  cliPath: string;
  vault: string;
  appVersion: string;
  cli: Cli;
  binary: FileStamp;
  shimTarget?: { path: string; stamp: FileStamp };
  registry?: { path: string; stamp: FileStamp };
};

let memoryEntry: string | undefined;
let cachedStore: { ctor: typeof raycast.Cache; store: raycast.Cache } | undefined;

function raycastStore(): raycast.Cache | undefined {
  if (!Object.prototype.hasOwnProperty.call(raycast, "Cache")) return undefined;
  const ctor = raycast.Cache;
  if (typeof ctor !== "function") return undefined;
  if (cachedStore?.ctor === ctor) return cachedStore.store;
  try {
    const store = new ctor({ namespace: "memry-readiness" });
    cachedStore = { ctor, store };
    return store;
  } catch (error) {
    console.warn("Readiness cache unavailable; using in-memory fallback", error);
    return undefined;
  }
}

function readRaw(): string | undefined {
  const store = raycastStore();
  if (store) {
    try {
      const value = store.get(CACHE_KEY);
      return value || undefined;
    } catch (error) {
      console.warn("Could not read readiness cache", error);
      return undefined;
    }
  }
  return memoryEntry;
}

function writeRaw(value: string): void {
  memoryEntry = value;
  const store = raycastStore();
  if (!store) return;
  try {
    store.set(CACHE_KEY, value);
  } catch (error) {
    console.warn("Could not write readiness cache", error);
  }
}

export function invalidateReadinessCache(): void {
  memoryEntry = undefined;
  const store = raycastStore();
  if (!store) return;
  try {
    if (typeof store.remove === "function") store.remove(CACHE_KEY);
    else store.set(CACHE_KEY, "");
  } catch (error) {
    console.warn("Could not clear readiness cache", error);
  }
}

/**
 * The path of `memry-config.json` that `memrynote` reads (`crates/memry-desktop-kernel/src/paths.rs`).
 * Returns `undefined` when `MEMRY_DEVICE` is set, because an unpackaged `dev` device hashes its
 * checkout directory and cannot be derived here.
 */
export function registryConfigPath(): string | undefined {
  const override = process.env.MEMRY_APP_DATA_DIR;
  if (override) return join(override, "memry-config.json");
  if (process.env.MEMRY_DEVICE) return undefined;
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", BUNDLE_ID, "memry-config.json");
  }
  if (process.platform === "linux") {
    const base = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
    return join(base, BUNDLE_ID, "memry-config.json");
  }
  return undefined;
}

/**
 * Resolves the default vault path directly from `memry-config.json`, matching
 * `resolve_default_vault_path` (`crates/memrynote-cli/src/registry.rs`): the default vault, else
 * the only registered vault. Returns `undefined` when absent, unreadable, empty or ambiguous so
 * the caller falls back to the CLI for canonical resolution or errors.
 */
export function readDefaultVaultFromRegistry(): string | undefined {
  const path = registryConfigPath();
  if (!path) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const rawVaults = fields(parsed).get("vaults");
  if (!Array.isArray(rawVaults)) return undefined;
  const entries: { path: string; isDefault: boolean }[] = [];
  for (const entry of rawVaults) {
    const map = fields(entry);
    const vaultPath = map.get("path");
    if (typeof vaultPath === "string" && vaultPath !== "") {
      entries.push({ path: vaultPath, isDefault: map.get("isDefault") === true });
    }
  }
  const primary = entries.find((entry) => entry.isDefault);
  if (primary) return primary.path;
  return entries.length === 1 ? entries[0].path : undefined;
}

export function readCachedReadiness(
  prefs: MemryPreferences,
  isSupportedVersion: (version: string) => boolean,
): { state: "ready"; cli: Cli } | undefined {
  const raw = readRaw();
  if (!raw) return undefined;
  const entry = parseEntry(raw);
  if (!entry) {
    invalidateReadinessCache();
    return undefined;
  }
  if (entry.cliPath !== (prefs.cliPath ?? "") || entry.vault !== (prefs.vault ?? "")) return undefined;
  if (!isSupportedVersion(entry.appVersion)) {
    invalidateReadinessCache();
    return undefined;
  }
  if (entry.cli.app && isElectronApp(entry.cli.app)) {
    invalidateReadinessCache();
    return undefined;
  }
  const binary = statExecutable(entry.cli.file);
  if (!binary || !sameStamp(binary, entry.binary)) {
    invalidateReadinessCache();
    return undefined;
  }
  if (entry.shimTarget) {
    const target = statExecutable(entry.shimTarget.path);
    if (!target || !sameStamp(target, entry.shimTarget.stamp)) {
      invalidateReadinessCache();
      return undefined;
    }
  }
  if (prefs.vault) {
    if (!statSync(join(prefs.vault, ".memry"), { throwIfNoEntry: false })?.isDirectory()) {
      invalidateReadinessCache();
      return undefined;
    }
  } else {
    const currentRegistry = registryConfigPath();
    if (!entry.registry || !currentRegistry || entry.registry.path !== currentRegistry) {
      invalidateReadinessCache();
      return undefined;
    }
    const registry = statFile(currentRegistry);
    if (!registry || !sameStamp(registry, entry.registry.stamp)) {
      invalidateReadinessCache();
      return undefined;
    }
  }
  return { state: "ready", cli: entry.cli };
}

export function writeCachedReadiness(prefs: MemryPreferences, cli: Cli, appVersion: string): void {
  if (cli.app && isElectronApp(cli.app)) return;
  const binary = statExecutable(cli.file);
  if (!binary) return;
  const targetPath = readShimTarget(cli.file);
  let shimTarget: { path: string; stamp: FileStamp } | undefined;
  if (targetPath) {
    const targetStamp = statExecutable(targetPath);
    if (!targetStamp) return;
    shimTarget = { path: targetPath, stamp: targetStamp };
  }
  let registry: { path: string; stamp: FileStamp } | undefined;
  if (!prefs.vault) {
    const path = registryConfigPath();
    const stamp = path ? statFile(path) : undefined;
    // Fail closed: without an on-disk `memry-config.json` stamp to validate, do not cache.
    if (!path || !stamp) return;
    registry = { path, stamp };
  }
  const entry: CachedEntry = {
    v: CACHE_VERSION,
    cliPath: prefs.cliPath ?? "",
    vault: prefs.vault ?? "",
    appVersion,
    cli,
    binary,
    ...(shimTarget ? { shimTarget } : {}),
    ...(registry ? { registry } : {}),
  };
  writeRaw(JSON.stringify(entry));
}

const READINESS_FAILURE_RE =
  /No default vault configured|Multiple vaults found|No CLI vault registry is available|Vault not found|not a MemryNote vault|Unknown command|Usage: memrynote|memry-config\.json.*could not be read/i;

export function isReadinessFailureMessage(message: string): boolean {
  return READINESS_FAILURE_RE.test(message);
}

function statFile(path: string): FileStamp | undefined {
  try {
    const st = statSync(path);
    if (!st.isFile()) return undefined;
    return { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, mode: st.mode };
  } catch {
    return undefined;
  }
}

function statExecutable(path: string): FileStamp | undefined {
  const stamp = statFile(path);
  if (!stamp) return undefined;
  try {
    accessSync(path, constants.X_OK);
    return stamp;
  } catch {
    return undefined;
  }
}

function sameStamp(a: FileStamp, b: FileStamp): boolean {
  return (
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size && a.ino === b.ino && a.mode === b.mode
  );
}

function parseStamp(value: unknown): FileStamp | undefined {
  const map = fields(value);
  const mtimeMs = map.get("mtimeMs");
  const ctimeMs = map.get("ctimeMs");
  const size = map.get("size");
  const ino = map.get("ino");
  const mode = map.get("mode");
  if (
    typeof mtimeMs !== "number" ||
    !Number.isFinite(mtimeMs) ||
    typeof ctimeMs !== "number" ||
    !Number.isFinite(ctimeMs) ||
    typeof size !== "number" ||
    !Number.isFinite(size) ||
    typeof ino !== "number" ||
    !Number.isFinite(ino) ||
    typeof mode !== "number" ||
    !Number.isFinite(mode)
  ) {
    return undefined;
  }
  return { mtimeMs, ctimeMs, size, ino, mode };
}

function parseCli(value: unknown): Cli | undefined {
  const map = fields(value);
  const file = map.get("file");
  const prefix = map.get("prefix");
  const app = map.get("app");
  if (
    typeof file !== "string" ||
    file === "" ||
    !Array.isArray(prefix) ||
    !prefix.every((item): item is string => typeof item === "string") ||
    (app !== undefined && typeof app !== "string")
  ) {
    return undefined;
  }
  return app !== undefined ? { file, prefix, app } : { file, prefix };
}

function parsePathStamp(value: unknown): { path: string; stamp: FileStamp } | undefined {
  const map = fields(value);
  const path = map.get("path");
  const stamp = parseStamp(map.get("stamp"));
  if (typeof path !== "string" || path === "" || !stamp) return undefined;
  return { path, stamp };
}

function parseEntry(raw: string): CachedEntry | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn("Discarding corrupt readiness cache", error);
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const map = fields(parsed);
  const cliPath = map.get("cliPath");
  const vault = map.get("vault");
  const appVersion = map.get("appVersion");
  const cli = parseCli(map.get("cli"));
  const binary = parseStamp(map.get("binary"));
  if (
    map.get("v") !== CACHE_VERSION ||
    typeof cliPath !== "string" ||
    typeof vault !== "string" ||
    typeof appVersion !== "string" ||
    !cli ||
    !binary
  ) {
    return undefined;
  }
  const rawShim = map.get("shimTarget");
  const shimTarget = rawShim === undefined ? undefined : parsePathStamp(rawShim);
  if (rawShim !== undefined && !shimTarget) return undefined;
  const rawRegistry = map.get("registry");
  const registry = rawRegistry === undefined ? undefined : parsePathStamp(rawRegistry);
  if (rawRegistry !== undefined && !registry) return undefined;
  return { v: CACHE_VERSION, cliPath, vault, appVersion, cli, binary, shimTarget, registry };
}
