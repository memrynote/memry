# Voice Transcription

Transcribe captured voice memos into text.

The backend you pick here is also what powers dictation in the Agent Chat prompt bar — see
[Dictating a prompt](/user-guide/ai/agent-mcp#dictating-a-prompt). Dictated audio is transcribed and
discarded rather than filed as an inbox item.

<!-- screenshot: voice settings panel -->

## Two Backends

| Backend                | Where it runs | Pros                                   | Cons                                         |
| ---------------------- | ------------- | -------------------------------------- | -------------------------------------------- |
| **Local TinyASR**      | Your machine  | Private, free, offline                 | Requires a download for each language pack   |
| **OpenAI Whisper API** | OpenAI cloud  | Faster on small devices, latest models | Requires API key, content leaves your device |

Pick a backend in [Settings → AI & Agents](/user-guide/settings#ai) → **On-device** → **Voice memos** →
**Transcribe with**.

## Local TinyASR

Local transcription is the default. No language pack comes with the app, and starting the app does not download one.

1. Try to record a voice memo or dictate a prompt. If no pack is installed, Settings opens and highlights **Voice transcription**.
2. Choose a language. English is selected initially. Click **Download** to install the pack shown.
3. After the download, start recording. The microphone does not turn on automatically. If you were retrying an existing memo, transcription resumes automatically.

To add another language, go to **Settings → AI & Agents → On-device → Voice transcription**. The selector chooses what to download, not what to speak. TinyASR detects one language per recording among the installed languages. Some languages share a pack. For example, downloading Turkish also installs Azerbaijani.

### Size and storage

The first English download is about 40 MB, including the shared language and speech detectors. Adding Turkish takes about 31 MB more. After installation, transcription works offline.

All vaults on this computer share the files in `models/voice-transcription/tinyasr/` inside the [app data folder](/guide/install#where-the-app-keeps-its-files). The app checks each download against its expected size and SHA-256 checksum. Click **Download** again to resume an interrupted download.

If you previously used local Whisper, download a language for TinyASR. Your old model remains on disk.

## OpenAI Whisper API

To send recordings to OpenAI instead, follow these steps:

1. Settings → AI & Agents → **Models** → **Voice memos** → **Transcribe with**: **OpenAI**
2. Paste your key in **OpenAI API Key** and save it
3. The key is stored on this device, encrypted with the operating system's secure storage, not in the vault

**Spoken language** applies only to OpenAI. Leave it unset for automatic detection.

Each transcription call counts against your OpenAI quota.

## Memo Naming

Voice memos can be renamed automatically after transcription. In Settings -> AI -> Voice
Transcription -> Memo names, choose:

- **Transcript title** - uses the first sentence of the transcript, trimmed to a short title
- **Timestamp** - keeps a predictable `Voice memo YYYY-MM-DD HH:mm` name
- **Do not rename** - leaves the original capture title unchanged

Renaming only applies while the item still has its generated voice memo title; edited titles are
preserved.

## How Voice Memos Are Captured

The [Inbox](/user-guide/inbox/capturing) supports voice capture from the header and inline quick
capture surfaces. Recorded audio is queued for transcription.

Transcribed items appear in the inbox under the **voice** content type filter. The original audio is preserved as an attachment.

When a transcribed voice memo is filed into a note, task, or project, the audio attachment keeps its
transcript with the file so the player and transcript stay together.

If voice setup is incomplete, memrynote opens AI settings instead of starting a recording.

## Microphone Permission

Recording needs access to your microphone. memrynote asks only for audio. It never asks for the
camera or for screen capture. Each operating system controls the access differently:

| System  | The first recording                                                                                                                      | If recording fails                                                                                                                                                                              |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | macOS asks whether memrynote may use the microphone. memrynote's window can then ask too, as every macOS web view does. Click **Allow**. | Open System Settings → Privacy & Security → Microphone and turn on memrynote. The **Settings** button next to the error opens that pane.                                                        |
| Windows | Windows shows no prompt. It allows or blocks the microphone for every desktop app.                                                       | Open Settings → Privacy & security → Microphone, then turn on **Microphone access** and **Let desktop apps access your microphone**. The **Settings** button next to the error opens that page. |
| Linux   | No prompt. memrynote lets its own window use the microphone.                                                                             | Check that your system's sound settings list an input device. Linux has no permission pane to open.                                                                                             |

"No microphone found" means the system reports no input device. Connect one, or pick one in your
system's sound settings, then record again.

## What's Sent Where

| Provider       | What leaves your device                     |
| -------------- | ------------------------------------------- |
| Local TinyASR  | Nothing                                     |
| OpenAI Whisper | Audio file → OpenAI API; transcript returns |

memrynote does not forward audio through the sync server.

## Transcription Quality

Background noise, multiple speakers, and technical jargon hurt accuracy. Editing the resulting text is normal — memrynote treats the transcript as a starting point.

## Disabling

Disabling **Enable** in the AI panel halts new transcriptions. Existing inbox voice items stay; their transcripts (if any) remain.

## See Also

- [Inbox](/user-guide/inbox/capturing)
- [Provider Setup](/user-guide/ai/provider-setup)
