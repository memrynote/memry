# MemryNote · 17 December 2026

One 44-second film: 1920 × 1080, 60 fps, H.264 and AAC. Desktop `2026.1217.1` (`v2026-12-17`) was published at 23:12:42 Europe/Istanbul on 17 December. iOS `0.1.0` build `1022` is an **Internal TestFlight Preview**, not a public release. Both correspond to source `cb0afc775035c8bfade44bd1cf65d3877b47d8b7`.

| Time  | Picture                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------- |
| 00–04 | The dot and date reels introduce 17 December; the first digit opens onto the Desktop event form.   |
| 04–12 | The recurrence menu opens and selects Weekly on Friday.                                            |
| 12–18 | Set a 15-minute reminder and save. The calendar reveals the three Friday instances.                |
| 18–24 | The repeating-task drag moves its time from 10:00 to 11:30.                                        |
| 24–28 | F2 selects the note title in place; the edited title appears in the note.                          |
| 28–38 | iPhone Notes: Compact list, View options, then Detailed. Cut in on the real preview, tag and time. |
| 38–44 | Brand mark and wordmark; the end card states Desktop Released and iOS Internal TestFlight Preview. |

The film makes no notification-delivery, edit-scope or public iOS availability claim. Counts are omitted. The reels roll onto the day of the month, not a feature count.

## Capture provenance

Desktop capture PNGs are copied from `../release-2026-12-17/shots`. The separate Desktop source and film are not modified. They use an isolated demo vault on the published Desktop build. The cuts across the event, drag and F2 states use the captured app pixels.

`shots/ios-notes-detailed.mp4` is the independent worker's iPhone 17 (iOS 27.2) simulator recording in an offline demo vault. It is an unmodified copy of `notes-detailed.mp4`, SHA-256 `e94266cdfcf1be67a7b8a7d9c8360ab4ea93ce48374ce5bb50421df34406b163`. It shows a clean Debug rebuild of the exact source above (`0.1.0` build `1022`), byte-matched to the installed simulator app; it is **not** the signed TestFlight binary. The film crops away the unrelated dated bookmark and never paints or alters an iOS control or result row. The clock maps the recording forward only.

## Source and rebuild

`timeline.js` is the shared strict-JSON cue sheet. `index.html` and `mobile.js` compose the captures; `render.mjs` extracts a 60 Hz sample sequence from the VFR phone recording and awaits each decoded frame. `score.py` arranges the original 120 BPM synth track with the picture cues, Bm9–Gmaj9–Dmaj9–A6/9 loops and a Dmaj9 wordmark resolution. Listen to the final mix; meter readings don't replace a listening pass.

Run from this folder with the repo dependencies, a local Playwright Chromium, Python with NumPy and SciPy, FFmpeg, FFprobe and ImageMagick. Set `SCORE_PYTHON` if this interpreter is not `python3`.

```sh
./build.sh                                                    # picture + audio + local MP4
node render.mjs --stills 6,16.75,31.5,35.5,41 --dir /tmp/stills # frame checks
python3 qa.py                                                 # final MP4 evidence in qa/
```

`build.sh` exports `events.json` from the picture before synthesizing and muxes the score at −14 LUFS. No source or artifact is copied to the Desktop delivery folder by this build.
