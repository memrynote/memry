import { open } from "@raycast/api";
import type { Cli } from "./cli/locate";

/** The app the CLI came from opens the link, not whichever build macOS picks for `memry://`. Run it with `performAction`. */
export const openInApp = (cli: Cli, link: string) => ({ title: "Open in MemryNote", run: () => open(link, cli.app) });
