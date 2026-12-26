# Public Beta cut rehearsal · r2

This is a **prepublication draft**. The README records the external-availability hold for exact build `1022`.

## Source and picture decisions

- Copy-forward references: Stageshow `close-up`, `calendar`, and `phone-touch`. The Desktop clips inherit the previous film's framing and the same capture PNGs: Friday recurrence, reminder and saved series; dragged task time; F2 and the renamed title. The Stageshow runtime is not used.
- **Quick Open:** establish Tasks with the actual pull-down prompt. Cut below the status bar to show the actual recent-note list, then show Fixture roadmap open. Keep the note title whole; closing note-body lines at the edge of the frame are incidental.
- **Detailed Notes:** retain the show-by-example action from the prior cut. The actual Compact selection becomes Detailed; the hold favors note body previews, `#fixture`, and modified time. The unrelated dated bookmark is cropped out.
- **Calendar Alerts:** establish the real editor, reframe to show the complete native reminder menu and both selected offsets, return to the actual Save button, then reframe the saved event's two reminder rows. The rows remain unmodified. This demonstrates saved alert settings only, not OS notification delivery.
- Each iOS reframe is an editorial cut from the same forward-running recording. The shutter uses one sample on the cut frame; motion blur never blends the two crops. All iOS scenes and the end card use the approved `iOS · Public Beta` label; the end card shows `0.1.0` and no build number.

## Final picture checks

Inspected the [one-frame-per-second overview](qa/overview-1fps.jpg), 0.1 s chapter and action steps, and consecutive 60 fps frames on every iOS reframe: [Quick Open](qa/quick-open-cut-60fps.jpg), [Detailed Notes](qa/detailed-notes-cut-60fps.jpg), [Calendar Alerts](qa/calendar-alerts-cut-60fps.jpg). The brief overlap when the first Calendar picker closes at about 45.85 s is the native dismissal in the capture, not a reframing blend.

The independent stills review and final 390 px MP4 checks confirm the recent list and opened note ([Quick Open](qa/quick-open-390.jpg)), the real Detailed result ([Detailed Notes](qa/detailed-notes-390.jpg)), both saved alerts ([Calendar Alerts](qa/calendar-alerts-390.jpg)), and the marketing version/status ([end card](qa/readability-390.jpg)). [FFprobe](qa/ffprobe.json) reports 1920 × 1080, 60/1 fps, 3,480 frames, and 58.000 s on each stream.

## Final audio checks

Original 120 BPM score. The [final mux](qa/audio.txt) measures −14.0 LUFS integrated, 2.5 LU loudness range and −2.4 dBTP. Review of the [waveform and spectrum](qa/audio.png) shows the groove through the cuts, the short gap before the logo, and the decay under the end card. The 500 Hz–2 kHz share at 10–20 s is 1.3 dB below the explainer reference ([comparison](qa/band-comparison.txt)). The AAC-only calibration left the picture stream byte-identical; both streams [decoded without error](qa/decode.txt). [MP4 SHA-256](qa/sha256.txt).

Not checked: subjective listening, the signed TestFlight binary, live public availability, or OS notification delivery. No release, upload, deployment, or Desktop delivery copy was made.
