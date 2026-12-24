# Inline AI Menu

Transform selected text in the editor without leaving it.

<!-- screenshot: inline AI menu open over a text selection -->

## Opening the Menu

Select text in any note or journal entry. The formatting toolbar shows an **AI** button — click it (or press `Cmd/Ctrl+J`, or type `/ai`) to open the prompt menu.
If the global **Settings -> AI -> Enable** switch is off, memrynote hides the inline AI menu and slash
menu AI commands entirely.

## Built-in Actions

With text selected, the menu lists these actions in this order:

| Action                   | Effect                                                               |
| ------------------------ | -------------------------------------------------------------------- |
| **Fix Spelling**         | Correct spelling mistakes                                            |
| **Translate…**           | Fill the prompt with "Translate into ", so you can name the language |
| **Improve Writing**      | Make the text clearer and better structured, keeping its meaning     |
| **Fix Grammar**          | Fix grammar, spelling and punctuation, keeping the meaning and tone  |
| **Simplify**             | Rewrite with shorter sentences and simpler words                     |
| **Expand**               | Add more detail and explanation                                      |
| **Summarize**            | Shorten to a concise version that keeps the key points               |
| **Extract Action Items** | Add a checklist of the action items in the selection                 |
| **Translate to English** | Replace the selection with its English translation                   |
| **Translate to Turkish** | Replace the selection with its Turkish translation                   |

With no text selected (`Cmd/Ctrl+J` at the cursor, or `/ai`), the menu lists:

| Action               | Effect                                                    |
| -------------------- | --------------------------------------------------------- |
| **Summarize**        | Add a summary of the note                                 |
| **Add Action Items** | Add action items drawn from the note                      |
| **Write Anything…**  | Fill the prompt with "Write about ", so you can finish it |
| **Continue Writing** | Continue from where the text ends, in the same tone       |

## Custom Prompt

Above the built-ins, a free-form input accepts any instruction. Examples:

- "Convert to a numbered list"
- "Translate to Spanish"
- "Make this more vivid with sensory details"
- "Reframe as a question"

The custom prompt sees your selected text as input and returns a rewrite.

## Result Handling

After a transformation:

- The result appears in a **diff view** (additions green, removals red)
- Buttons: **Accept**, **Discard**, **Try again**
- "Try again" re-runs with the same prompt for a different draft

Until you accept, your original text is unchanged.

## Cancelling a Generation

Dismissing the menu while a transformation is still streaming cancels the request to
the provider. Nothing keeps generating in the background, so a run you walked away
from stops consuming local model time (Ollama) or API tokens (OpenAI, Anthropic, Google Gemini).

## Provider

Inline AI uses whichever provider you configured in [Settings → AI Inline](/user-guide/settings#ai-inline):

- **Ollama** — runs models locally; free; private; requires you to have Ollama running
- **OpenAI** — uses GPT models via API; needs an API key
- **Anthropic** — uses Claude models via API; needs an API key
- **Google Gemini** — uses Gemini models via the Google AI API; needs an API key
- **Custom** — any OpenAI-compatible endpoint, such as OpenRouter; needs a base URL and, if the endpoint requires one, an API key

See [Provider Setup](/user-guide/ai/provider-setup) for configuring each.

## Privacy

Requests go to whichever provider you chose. With **Ollama**, your text never leaves your machine. With **OpenAI**, **Anthropic**, **Google Gemini**, or a **Custom** endpoint, the request goes to that API — review their data policies before sending sensitive content.

memrynote never proxies these requests through the sync server. The connection is direct from your device to the provider.

Inline AI opens no port and runs no local server. The editor prepares each request and hands
it to memrynote's core, which adds your API key (if the provider needs one) and sends the
request to the provider. The key stays in the core and never reaches the editor's web page.
memrynote refuses a request larger than 25 MiB, and it ends every request when you reload the
window or close the vault.

## When the Menu Doesn't Appear

- AI is disabled globally in [Settings → AI](/user-guide/settings#ai)
- AI Inline is disabled in [Settings → AI Inline](/user-guide/settings#ai-inline)
- The provider isn't configured (Ollama not running, missing API key)
- The selection is empty

A status icon in the toolbar indicates whether the provider is reachable.

## See Also

- [Provider Setup](/user-guide/ai/provider-setup)
- [Embeddings & Semantic Search](/user-guide/ai/embeddings-search) — semantic search uses different on-device infrastructure
