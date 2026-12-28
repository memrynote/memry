# Android spike evidence

Architectural spikes on Android record empirical measurements before production code commits to a platform path. Every spike lives in its own directory (`S<nn>-<topic>/`) with a machine-readable `summary.json`, a decision record (`S<nn>-<topic>.md`) whose first line names the outcome, and the raw logs, frame timings, accessibility dumps, and screenshots collected during the runs.

## Conditions format

Every decision record and `summary.json` records the run environment so numbers can be compared across runs and reproduced:

- AVD name, API level, ABI, and `ro.build.fingerprint`
- Gboard `versionName` (`dumpsys package com.google.android.inputmethod.latin`) and active `default_input_method`
- Compose BOM and resolved `foundation` / `ui` artifact versions
- Host machine (CPU, cores, RAM, macOS version, load average during frame-timing runs)
- Base git commit

Every screenshot carries a harness banner naming the candidate, API level, case label, and block count. No user data, vault content, account, or key appears in any evidence file.

## Index

| Spike | Question                                                                                                                   | Outcome     | Record                                                                |
| ----- | -------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------- |
| S09   | Per-block rich text editor: Compose `BasicTextField` over `TextFieldState` (A) vs platform `EditText` in `AndroidView` (B) | `undecided` | [S09-editor-architecture.md](./S09-editor/S09-editor-architecture.md) |
