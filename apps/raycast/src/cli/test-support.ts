import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * The crate's test binary, which takes the CLI's arguments directly. CI builds it before `npm test`;
 * locally run `cargo build -p memrynote-cli` in `crates/`, or point `MEMRYNOTE_CLI_BIN` at a build.
 */
export function cliBinary(): string {
  const bin = process.env.MEMRYNOTE_CLI_BIN ?? resolve(__dirname, "../../../../crates/target/debug/memrynote-cli");
  if (!existsSync(bin)) {
    throw new Error(`${bin} is missing: run \`cargo build -p memrynote-cli\` in crates/ or set MEMRYNOTE_CLI_BIN`);
  }
  return bin;
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "memry-raycast-"));
}

/** A device public key, as the app writes `device-id.pub` (`crates/memrynote-cli/tests/inbox.rs`). */
const DEVICE_PUBLIC = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

/**
 * A sandbox: an app data folder with an empty vault registry and a device key (`MEMRY_APP_DATA_DIR`),
 * no Electron profile (`MEMRY_ELECTRON_PROFILE_DIR`), and a vault that `vault init` created in a temp
 * directory. The CLI then never reads the user's own profile or vault.
 */
export function sandbox(): { appData: string; vault: string } {
  const root = tempDir();
  const appData = join(root, "appdata");
  const vault = join(root, "vault");
  mkdirSync(appData);
  writeFileSync(join(appData, "device-id.pub"), DEVICE_PUBLIC);
  process.env.MEMRY_APP_DATA_DIR = appData;
  process.env.MEMRY_ELECTRON_PROFILE_DIR = join(root, "no-electron-profile");
  execFileSync(cliBinary(), ["--vault", vault, "--json", "vault", "init"], { env: process.env });
  return { appData, vault };
}

/** An executable `sh` script at `path` with `body` after the shebang. */
export function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A fake `.app` bundle whose `MemryNote` binary is `body`; `electron` adds Electron's framework. */
export function fakeApp(dir: string, body: string, electron = false): string {
  const app = join(dir, "MemryNote.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  if (electron) mkdirSync(join(app, "Contents", "Frameworks", "Electron Framework.framework"), { recursive: true });
  script(join(app, "Contents", "MacOS", "MemryNote"), body);
  return app;
}
