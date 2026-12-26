#!/usr/bin/env -S python3 -I -S
"""RUSTC_WRAPPER for scripts/local-build-timing.mjs (#7763).

Runs the command it is given, then appends one JSON line with that command's rusage (user and
system CPU seconds, peak RSS of the largest process in its tree) to the log the timing script names.
Node cannot read a child's rusage, which is why this is Python: getrusage(RUSAGE_CHILDREN) after the
wait covers the command and every descendant it reaped, so a rustc's linker is in its numbers.

  LOCAL_BUILD_TIMING_LOG        the log of every rustc cargo runs (inherited by the whole build)
  LOCAL_BUILD_TIMING_OUTER_LOG  the log of this one call; removed from the environment the command
                                sees, so the rustc calls inside it write to LOCAL_BUILD_TIMING_LOG

Without either it only runs the command. The command's exit status is the wrapper's.
"""

import json
import os
import resource
import subprocess
import sys


def main():
    outer = os.environ.pop("LOCAL_BUILD_TIMING_OUTER_LOG", None)
    log = outer or os.environ.get("LOCAL_BUILD_TIMING_LOG")
    argv = sys.argv[1:]
    if not argv:
        print("local-build-timing-rusage: no command", file=sys.stderr)
        return 2
    calls = os.environ.get("LOCAL_BUILD_TIMING_CALLS")
    if calls and not outer:
        with open(calls, "ab") as counter:
            counter.write(b"1")
    try:
        # Inherited descriptors stay open: cargo hands rustc its jobserver as fds in CARGO_MAKEFLAGS,
        # and without them rustc warns and runs outside the job limit.
        code = subprocess.call(argv, close_fds=False)
    except OSError as error:
        print(f"local-build-timing-rusage: {argv[0]}: {error}", file=sys.stderr)
        return 127
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    if log:
        at = argv.index("--crate-name") + 1 if "--crate-name" in argv[:-1] else None
        record = {
            "program": os.path.basename(argv[0]),
            "crate": argv[at] if at else None,
            "package": os.environ.get("CARGO_PKG_NAME"),
            "manifestDir": os.environ.get("CARGO_MANIFEST_DIR"),
            "test": "--test" in argv,
            # Cargo asks every unit it compiles for JSON diagnostics; build-script probes
            # (autocfg and the like) and cargo's own `___` target probe do not.
            "cargoUnit": "--error-format=json" in argv and argv[at] != "___" if at else False,
            "user": usage.ru_utime,
            "system": usage.ru_stime,
            # macOS reports bytes, Linux kilobytes.
            "maxRssBytes": usage.ru_maxrss if sys.platform == "darwin" else usage.ru_maxrss * 1024,
            "exit": code,
        }
        try:
            with open(log, "a") as out:
                out.write(json.dumps(record) + "\n")
        except OSError as error:
            print(f"local-build-timing-rusage: cannot write {log}: {error}", file=sys.stderr)
            return 125
    # A command killed by a signal: the shell's convention.
    return code if code >= 0 else 128 - code


sys.exit(main())
