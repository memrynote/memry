/** The fields of a JSON object (none for anything else), for parsers that read CLI output. */
export function fields(value: unknown): Map<string, unknown> {
  return new Map<string, unknown>(typeof value === "object" && value !== null ? Object.entries(value) : []);
}
