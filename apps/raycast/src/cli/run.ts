import { execFile } from "node:child_process";
import { getPreferenceValues } from "@raycast/api";
import { isElectronApp } from "./locate";
import type { Cli } from "./locate";
import { invalidateReadinessCache, isReadinessFailureMessage } from "./readiness-cache";

/** User text for `--stdin-json`, so it never meets the CLI's argv grammar (`crates/memrynote-cli/src/parse/stdin_json.rs`). */
export type CliInput = { positionals?: string[]; flags?: Record<string, string | string[]> };

export type MemryPreferences = { vault?: string; cliPath?: string };

/** The CLI answers in well under a second; past this it is stuck. */
export const TIMEOUT_MS = 15_000;
/** Room for `notes list`, whose every row carries the note's full content. */
const MAX_BUFFER = 256 * 1024 * 1024;

/** A failed CLI run. `message` is what the user reads: the CLI's own stderr when it gave one. */
export class MemryCliError extends Error {
  /** True when the file could not be started at all (missing, not executable). */
  readonly notRunnable: boolean;
  /** True when `execMemry` refused an Electron build without starting it. */
  readonly electronRefused: boolean;

  constructor(message: string, notRunnable = false, electronRefused = false) {
    super(message);
    this.name = "MemryCliError";
    this.notRunnable = notRunnable;
    this.electronRefused = electronRefused;
  }
}

export function preferences(): MemryPreferences {
  const { vault, cliPath } = getPreferenceValues<MemryPreferences>();
  return { vault: vault || undefined, cliPath: cliPath || undefined };
}

/**
 * Runs one command with the `cli` a `ready` readiness returned, against the vault of the preferences,
 * and returns its parsed `--json` output. Every piece of user text goes in `input`, never in `args`.
 * Throws `MemryCliError`; `signal` kills the run and rejects with the `AbortError`.
 */
export function runMemry(cli: Cli, args: string[], input?: CliInput, signal?: AbortSignal): Promise<unknown> {
  return execMemry(cli, args, { vault: preferences().vault, input, signal });
}

/**
 * The only place the extension starts a process: no shell, an argument array, a deadline. It never
 * runs an Electron app's CLI, which opens the default vault before it reads the command.
 */
export function execMemry(
  cli: Cli,
  args: string[],
  options: { vault?: string; input?: CliInput; signal?: AbortSignal } = {},
): Promise<unknown> {
  const { vault, input, signal } = options;
  const argv = [
    ...cli.prefix,
    ...(vault ? ["--vault", vault] : []),
    "--json",
    ...(input ? ["--stdin-json"] : []),
    ...args,
  ];
  const command = args.slice(0, 2).join(" ");
  if (cli.app && isElectronApp(cli.app)) {
    console.warn(`memrynote ${command} refused: ${cli.app} is the Electron build`);
    invalidateReadinessCache();
    return Promise.reject(
      new MemryCliError("This MemryNote is the old Electron build. Update MemryNote.", false, true),
    );
  }
  return new Promise((resolve, reject) => {
    const fail = (message: string, notRunnable = false) => {
      console.warn(`memrynote ${command} failed: ${message}`);
      if (notRunnable || isReadinessFailureMessage(message)) invalidateReadinessCache();
      reject(new MemryCliError(message, notRunnable));
    };
    const child = execFile(
      cli.file,
      argv,
      { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, killSignal: "SIGKILL", signal },
      (error, stdout, stderr) => {
        // The caller cancelled the run; it no longer wants an answer or a message.
        if (error instanceof Error && error.name === "AbortError") return reject(error);
        if (error) {
          const { code } = error;
          if (code === "ENOENT" || code === "EACCES") return fail(`Cannot run ${cli.file} (${code})`, true);
          if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return fail("MemryNote returned more output than expected");
          if (error.killed) return fail(`MemryNote did not answer within ${TIMEOUT_MS / 1000} seconds`);
          return fail(stderr.trim() || `MemryNote exited with code ${String(error.code)}`);
        }
        if (stdout.trim() === "") return resolve(undefined);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          fail("MemryNote printed output that is not JSON");
        }
      },
    );
    // The CLI may exit before it reads stdin (a usage error); the exit callback reports that.
    child.stdin?.on("error", (error) => console.warn(`memrynote ${command}: stdin`, error));
    child.stdin?.end(input ? JSON.stringify(input) : undefined);
  });
}
