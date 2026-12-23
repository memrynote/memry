# memrynote release film, 2026.12.17

40 seconds at 1920 × 1080, 60 fps. The film shows the published desktop build `2026.1217.1` (`v2026-12-17`). The opening and end card count three new features, one improvement, and four fixes from the published desktop release notes. The footage uses a local demo vault, with no account or personal content.

| Time    | Picture                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 0–4 s   | Two reels lock on `03`. App captures flash through the digits before the camera dives through the first reel.                    |
| 4–12 s  | The event form opens its recurrence menu and selects every Friday for a studio check-in.                                         |
| 12–18 s | The reminder picker sets a 15-minute alert. Save reveals three Fridays on the calendar.                                          |
| 18–24 s | A calendar task preview tracks the pointer from 10:00 AM to 11:30 AM and lands at the new time.                                  |
| 24–28 s | F2 opens the selected vault item's rename field. The sidebar types the new name; the crop widens to show the updated note title. |
| 28–34 s | Four fixes enter on staggered beats and collapse into the orange dot.                                                            |
| 34–40 s | The dot opens into the logo, followed by the wordmark, URL, and release counts.                                                  |

## Music

Original synthesized score at 120 BPM. A Bm9–Gmaj9–Dmaj9–A6/9 groove cues the menu, drag and key presses; the final chord resolves to Dmaj9 after a sixteenth of silence. The three wordmark syllables land on D5, A5 and F♯5. `build.sh` sets the final loudness to −14 LUFS. Listen to the muxed video before publishing.

## Editing and rebuild

The section starts and action cues are in `timeline.js`. The timeline assignment must remain strict JSON; the picture and score both parse it. For a new release, copy the folder rather than editing this one.

```sh
./build.sh                                     # cues, score, motion-blurred picture, final MP4
node render.mjs --stills 5.9,14.1,20.4,25.5      # render inspection frames without encoding the video
./build.sh --audio                             # replace the score without rerendering the picture
```

The build uses the repo's Playwright Chromium, `sharp`, `ffmpeg`, and `uv` with NumPy and SciPy. Preview over HTTP, not `file://`.

## Captures

All PNGs are app-window captures at 1550 × 900 in the warm light theme. The film keeps their native coordinates and composites cut regions inside the camera crop. It does not redraw the product UI.

| Files                      | Source                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `event-*.png`              | Calendar event creation, Friday recurrence menu, saved series in month view               |
| `reminder-*.png`           | Event reminder picker and its selected 15-minute state                                    |
| `task-*.png`, `drag-*.png` | Day view before, during and after an actual mouse drag, sampled at 6 px intervals         |
| `rename-*.png`             | Selected note, actual F2 focus and selection, successive real input states, updated title |
