/**
 * Runs `check` with the process in the IANA time zone `tz`; Node reads `TZ` again when it changes.
 * An async `check` is in the zone only until its first `await`.
 */
export function inZone<T>(tz: string, check: () => T): T {
  const zone = process.env.TZ;
  process.env.TZ = tz;
  try {
    return check();
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
}
