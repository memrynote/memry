import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const GOLDEN = resolve(__dirname, "../../../../crates/memrynote-cli/tests/golden");

type GoldenStep = { argv: string[]; exit: number; stdout: string };

/** The parsed stdout of every successful step of a CLI golden expected file whose argv is exactly `line`. */
export function goldenOutputs(file: string, line: string): unknown[] {
  const { steps }: { steps: GoldenStep[] } = JSON.parse(readFileSync(resolve(GOLDEN, file), "utf8"));
  return steps
    .filter((step) => step.argv.join(" ") === line && step.exit === 0)
    .map((step): unknown => JSON.parse(step.stdout));
}
