# MemryNote · 17 December 2026 · Public Beta prepublication draft

**HOLD — do not share this MP4 yet.** The public-branded film is for future use only. Share it **only after iOS 0.1.0 build 1022 is open to external testers through the public beta link**. At handoff, the external build state was `READY_FOR_BETA_SUBMISSION`, not externally available. This folder and its export do not release or distribute the build.

Desktop `2026.1217.1` (`v2026-12-17`) was published at 23:12:42 Europe/Istanbul on 17 December. Desktop and iOS point to source `cb0afc775035c8bfade44bd1cf65d3877b47d8b7`. The cards show the iOS marketing version (`0.1.0`), not the build number.

## 58-second cut

| Time  | Picture                                                                                |
| ----- | -------------------------------------------------------------------------------------- |
| 00–04 | Date reels introduce 17 December, then dive into the Desktop event form.               |
| 04–12 | The Desktop recurrence menu opens and selects Weekly on Friday.                        |
| 12–18 | Set a 15-minute reminder and save. The calendar reveals three Friday instances.        |
| 18–24 | Drag a repeating task from 10:00 to 11:30.                                             |
| 24–28 | F2 selects a note title in place; the renamed title appears in the note.               |
| 28–36 | Quick Open: pull down in Tasks, view recent notes, and open Fixture roadmap.           |
| 36–44 | Detailed Notes: choose Detailed, then show the real preview, tag and modified time.    |
| 44–52 | Calendar Alerts: set 15-minute and one-hour reminders, save, and show both saved rows. |
| 52–58 | MemryNote brand card; separate Desktop and iOS labels.                                 |

## Capture provenance

Desktop and Detailed Notes footage are copied byte-for-byte from the previous release film. The iOS media uses an offline fixture vault on iPhone 17 (iOS 27.2). The capture worker verified the clean, exact-source Debug rebuild of `0.1.0` build `1022` against the installed simulator app; Quick Open and Calendar Alerts match the source of successful CI run `50127465841`. These are real app recordings, not footage from the signed TestFlight binary. The Detailed close-up keeps the unrelated dated bookmark out of frame. Calendar Alerts proves saved settings, not OS notification delivery.

| Source copied into `shots/` | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| `ios-quick-open.mp4`        | `c461aa419fc2328224c21d5692ac03bec0385135c096b40bf231b219e708686f` |
| `ios-notes-detailed.mp4`    | `e94266cdfcf1be67a7b8a7d9c8360ab4ea93ce48374ce5bb50421df34406b163` |
| `ios-calendar-alerts.mp4`   | `c6c572989f8a49a4d99dc270074bd10a7d9ee7b5680000ad27e020f51fd58228` |

## Rebuild and verification

`timeline.js` is the strict-JSON cue sheet for the copy-forward renderer and the original 120 BPM score. With the repo dependencies, Playwright Chromium, Python with NumPy/SciPy, FFmpeg, FFprobe, and ImageMagick installed, run `./build.sh` then `python3 qa.py` from this folder. Set `SCORE_PYTHON` to the interpreter with NumPy and SciPy if needed. The build guards against exporting without all three chapters or overwriting an existing full export.

The export is `memrynote-release-2026-12-17-desktop-ios-r2.mp4`: one H.264/AAC file, 1920 × 1080 at 60 fps. The QA evidence is in `qa/`; listen to the delivered score before sharing. The previous film and Desktop delivery stay untouched.
