# Voice Transcription

Transcribe captured voice memos into text.

The backend you pick here is also what powers dictation in the Agent Chat prompt bar — see
[Dictating a prompt](/user-guide/ai/agent-mcp#dictating-a-prompt). Dictated audio is transcribed and
discarded rather than filed as an inbox item.

<!-- screenshot: voice settings panel -->

## Two Backends

| Backend                | Where it runs | Pros                                   | Cons                                         |
| ---------------------- | ------------- | -------------------------------------- | -------------------------------------------- |
| **Local Whisper**      | Your machine  | Private, free, offline                 | Larger models = larger downloads             |
| **OpenAI Whisper API** | OpenAI cloud  | Faster on small devices, latest models | Requires API key, content leaves your device |

Pick a backend in [Settings → AI & Agents](/user-guide/settings#ai) → **Models** → **Voice memos** →
**Transcribe with**.

## Local Whisper

memrynote runs Whisper Small on your computer — a balance of accuracy and speed. Local is the
default backend.

### Setup

1. Open Settings → AI & Agents → **Models**.
2. Under **On-device models**, find **Voice transcription** and click **Download**.
3. Wait while the status reads **Downloading**. It then reads **Downloaded**, and **Ready** while
   the model is loaded for a transcription.

If you picked OpenAI before, set **Voice memos** → **Transcribe with** back to **Local**.

### Model size and location

The model is one file, `ggml-small.bin`, of about 488 MB (487,601,967 bytes). Make sure you have
that much free disk space before you download it. memrynote downloads it once per computer, and
every vault uses the same copy.

The file is stored in `models/voice-transcription/` inside the
[app data folder](/guide/install#where-the-app-keeps-its-files). memrynote checks the file's size
and SHA-256 checksum before it uses it. An interrupted download continues from where it stopped the
next time you click **Download**. A file that fails the check is deleted, and the next download
starts over.

<!-- legacy:start -->

This section is for readers who used the Electron version of memrynote, the desktop app released
before this one.

Download the model again. The Electron version used a different file format, so its download does
not count.

<!-- legacy:end -->

Local Whisper does not run on Windows on ARM computers. Use the OpenAI backend there.

Local transcription starts a native helper process while Whisper runs. After a transcription request
finishes and no new voice work starts, memrynote shuts that helper down after a short idle period so the
model can release memory.

### Languages

Whisper Small handles dozens of languages well. For unusual languages, larger Whisper models tend to do better — see the open-source Whisper docs for tradeoffs.

## Spoken Language

Set the language you speak in Settings → AI → Voice memos → **Spoken language**. Both backends
transcribe in that language. Until you pick one, local Whisper transcribes English and OpenAI
detects the language itself. The setting applies to new transcriptions
and retries; existing transcripts are not changed.

## OpenAI Whisper API

For machines that struggle with local Whisper or when you want maximum accuracy:

1. Settings → AI & Agents → **Models** → **Voice memos** → **Transcribe with**: **OpenAI**
2. Paste your key in **OpenAI API Key** and save it
3. The key is stored on this device, encrypted with the operating system's secure storage, not in the vault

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
| Local Whisper  | Nothing                                     |
| OpenAI Whisper | Audio file → OpenAI API; transcript returns |

memrynote does not forward audio through the sync server.

## Transcription Quality

For clear speech in supported languages, Whisper produces near-broadcast quality transcripts. Background noise, multiple speakers, and technical jargon hurt accuracy. Editing the resulting text is normal — memrynote treats the transcript as a starting point.

## Disabling

Disabling **Enable** in the AI panel halts new transcriptions. Existing inbox voice items stay; their transcripts (if any) remain.

## See Also

- [Inbox](/user-guide/inbox/capturing)
- [Provider Setup](/user-guide/ai/provider-setup)
