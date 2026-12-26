# Rehearsal

## Picture

Filmed the Stageshow `close-up`, `calendar`, and `phone-touch` reference stills. The Desktop crops follow the first two references' focus on one control or event. The iPhone shot takes the actual portrait recording from toolbar context to a close-up, with no redrawn UI. The release renderer does not import the Stageshow runtime.

- Desktop: the real screenshots show Weekly on Friday, a 15-minute reminder, Create and three Friday instances. At Save, the editorial cursor lands on Create and its ring leaves with the form. The repeating-task drag uses the captured intermediate states. F2 shows selected text before the renamed editor title. The orange badge on the first Friday is part of the calendar capture.
- iOS: the real View options menu shows Compact checked, then the actual Detailed rows appear. The cut at 33.50 s keeps the note titles, body previews, modified time and `#fixture` tag whole. The unrelated “18 December 2026” bookmark never enters the film's crop. “Internal TestFlight Preview” is visible over the iOS sequence and on the end card.
- Fresh-eye review flagged the opener caption tail. It now clears before the dive. The first mux revealed one motion-blended frame at the 33.50 s cut; switched that frame to a single shutter sample and inspected nine consecutive frames from the final mux. The final end-card transition also keeps the dot and mark in a single handoff.

Final picture evidence: [one frame per second](qa/overview-1fps.jpg), [Desktop Save](qa/desktop-save.jpg), [iOS actions](qa/ios-actions.jpg), [iOS cut frame by frame](qa/ios-cut-60fps.jpg), and [390 px readability](qa/readability-390.jpg). The cut and transition sheets step at 0.1 s except the dedicated 60 fps iOS cut check. Both streams fully decoded without error. [FFprobe](qa/ffprobe.json): 1920 × 1080, 60/1 fps, 2,640 frames, 44.000 s each; H.264 / AAC. [MP4 digest](qa/sha256.txt).

## Audio

Original 120 BPM synth score. [Final mux measurement](qa/audio.txt): −14.0 LUFS integrated, 3.6 LU range and −2.5 dBTP. Inspected the [spectrogram and waveform](qa/audio.png) and two-second RMS bars: the groove is continuous through the demonstrations, with a short designed gap at the logo handoff and a decaying tail. The 500 Hz–2 kHz band is 1.4 dB below the explainer reference at 10–20 s, normalized to full-band power ([comparison](qa/band-comparison.txt)).

Not checked: subjective playback or listening, the signed TestFlight binary, OS notification delivery, unfilmed iOS features, and Desktop appearance on Windows and Linux. No upload, deployment, release, or Desktop-folder copy was performed.
