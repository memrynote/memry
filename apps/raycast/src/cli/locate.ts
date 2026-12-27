import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getApplications } from "@raycast/api";

/** The app's bundle identifier (`apps/desktop/src-tauri/tauri.conf.json`). */
export const BUNDLE_ID = "com.memrynote.memry";

/** The first line after the shebang of every shim the app installs (`crates/memrynote-cli/src/shim.rs`). */
const SHIM_MARKER = "Memry terminal command shim";

/** The directories the app installs the `memrynote` shim into, in its order (`shim::default_bin_dirs`). */
export const SHIM_DIRS = ["/usr/local/bin", "/opt/homebrew/bin", join(homedir(), ".local", "bin")];

/** How to run the command line: `file` with `prefix` before the CLI's own arguments. */
export type Cli = {
  file: string;
  prefix: string[];
  /** The `.app` bundle the CLI runs from, when known. */
  app?: string;
};

export type Located =
  | { kind: "found"; cli: Cli }
  /** The `CLI Path` preference names nothing that runs. */
  | { kind: "missing-cli-path"; path: string }
  | { kind: "none" };

/**
 * Finds the command line, first hit wins: the `CLI Path` preference, the app found by bundle id,
 * then a `memrynote` shim. The app runs the CLI as `<app>/Contents/MacOS/MemryNote --cli <args>`
 * (`apps/desktop/src-tauri/src/main.rs`), so a user never has to install the terminal command.
 */
export async function locate(cliPath: string | undefined, shimDirs = SHIM_DIRS): Promise<Located> {
  if (cliPath) {
    const cli = fromCliPath(cliPath);
    return cli ? { kind: "found", cli } : { kind: "missing-cli-path", path: cliPath };
  }
  const apps = (await getApplications()).filter((app) => app.bundleId === BUNDLE_ID);
  // An Electron build and a Tauri build can both be installed; the Tauri one runs the CLI.
  const ordered = [...apps.filter((app) => !isElectronApp(app.path)), ...apps.filter((app) => isElectronApp(app.path))];
  for (const app of ordered) {
    const cli = fromApp(app.path);
    if (cli) return { kind: "found", cli };
  }
  for (const dir of shimDirs) {
    const cli = fromShim(join(dir, "memrynote"));
    if (cli) return { kind: "found", cli };
  }
  return { kind: "none" };
}

/** True for a bundle of the Electron build, whose CLI has no `version` command. */
export function isElectronApp(app: string): boolean {
  return existsSync(join(app, "Contents", "Frameworks", "Electron Framework.framework"));
}

/**
 * The `CLI Path` preference: an app bundle or the binary inside one runs with `--cli`; any other
 * file (the `memrynote` shim, the crate's `memrynote-cli` binary) takes the CLI's arguments as they are.
 */
function fromCliPath(path: string): Cli | undefined {
  if (path.endsWith(".app")) return fromApp(path);
  const app = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(path)?.[1];
  if (app) return isFile(path) ? { file: path, prefix: ["--cli"], app } : undefined;
  return fromShim(path);
}

function fromApp(app: string): Cli | undefined {
  const file = join(app, "Contents", "MacOS", "MemryNote");
  return isFile(file) ? { file, prefix: ["--cli"], app } : undefined;
}

/**
 * A `memrynote` command. A shim the app wrote names its target on its `exec` line; a shim whose
 * target is gone (the app was moved or deleted) counts as absent, so it never fails with a raw
 * `sh` error. A file without the marker is the user's own command and runs as it is.
 */
function fromShim(path: string): Cli | undefined {
  if (!isFile(path)) return undefined;
  let text: string;
  try {
    text = readHead(path, 64 * 1024);
  } catch (error) {
    console.warn(`Cannot read ${path}`, error);
    return undefined;
  }
  if (!text.includes(SHIM_MARKER)) return { file: path, prefix: [] };
  const target = shimTarget(text);
  if (!target || !isFile(target)) {
    console.warn(`Skipping ${path}: its target ${target ?? "(none)"} does not exist`);
    return undefined;
  }
  const app = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(target)?.[1];
  return { file: path, prefix: [], app };
}

/** The target executable of a Memry terminal command shim at `path`, or `undefined` when not a shim. */
export function readShimTarget(path: string): string | undefined {
  let text: string;
  try {
    text = readHead(path, 64 * 1024);
  } catch {
    return undefined;
  }
  if (!text.includes(SHIM_MARKER)) return undefined;
  return shimTarget(text);
}

/** The path on the shim's `exec "<path>"` line, unescaped as `escapeDoubleQuoted` escaped it. */
export function shimTarget(text: string): string | undefined {
  const quoted = /^exec "((?:[^"\\]|\\.)*)"/m.exec(text)?.[1];
  return quoted?.replace(/\\(.)/g, "$1");
}

/** At most `max` bytes from the start of `path`: a shim is a few lines, whatever sits at its path. */
function readHead(path: string, max: number): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(max);
    return buffer.toString("utf8", 0, readSync(fd, buffer, 0, max, 0));
  } finally {
    closeSync(fd);
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
