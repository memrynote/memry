/** Runs `check` with the process in the IANA time zone `tz`; Node reads `TZ` again when it changes. */
export function inZone(tz: string, check: () => void) {
  const zone = process.env.TZ;
  process.env.TZ = tz;
  try {
    check();
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
}
