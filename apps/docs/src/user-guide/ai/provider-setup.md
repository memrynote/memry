# Provider Setup

Configure the LLM provider used by the inline AI menu in the editor. Open from [Settings → AI Inline](/user-guide/settings#ai-inline).

<!-- screenshot: AI inline provider configuration in settings -->

## Supported Providers

| Provider          | Runs                           | Needs                                          |
| ----------------- | ------------------------------ | ---------------------------------------------- |
| **Ollama**        | Locally on your machine        | Ollama installed and running                   |
| **OpenAI**        | OpenAI cloud                   | API key                                        |
| **Anthropic**     | Anthropic cloud                | API key                                        |
| **Google Gemini** | Google AI cloud                | API key                                        |
| **Custom**        | Any OpenAI-compatible endpoint | Base URL; API key if the endpoint requires one |

Each built-in provider has its own model presets in the dropdown.

## Ollama (Local)

Best when you want privacy, no metering, and don't mind running an extra background process.

### Setup

1. Install [Ollama](https://ollama.com/) on your system.
2. Pull a model: `ollama pull llama3.2` (or any chat model you prefer).
3. In memrynote, set **Provider: Ollama**.
4. **Base URL**: defaults to `http://localhost:11434/v1` — adjust if Ollama runs on a different port or remote machine.
5. **Model**: pick from the dropdown (presets) or type a model name you've pulled locally.
6. Click **Test Connection**.

### Notes

- memrynote talks to Ollama's native `/api/chat` endpoint and automatically sets `num_ctx: 8192` per request. You do not need to set `OLLAMA_CONTEXT_LENGTH` or `OLLAMA_NUM_PARALLEL` — the context window is managed for you.
- No API key required for default local Ollama.
- Token costs: zero, but RAM usage scales with model size.

## OpenAI

### Setup

1. Get an API key from [platform.openai.com](https://platform.openai.com/).
2. **Provider: OpenAI**
3. Paste the API key into the input. Toggle visibility with the eye icon.
4. **Model**: pick from presets (e.g. `gpt-6.1-sol`, `gpt-6-luna`).
5. Click **Test Connection**.

### Notes

- Keys are stored in your operating system's keychain on this device, never in the vault's files
  or its settings database. See [Where Keys Live](#where-keys-live).
- Keys are never sent to the memrynote sync server.
- Each AI call hits OpenAI directly from your device.

## Anthropic

### Setup

1. Get an API key from [console.anthropic.com](https://console.anthropic.com/).
2. **Provider: Anthropic**
3. Paste the API key.
4. **Model**: pick a Claude preset (e.g. `claude-sonnet-5-5`).
5. Click **Test Connection**.

### Notes

Same key-storage and privacy properties as OpenAI.

## Google Gemini

### Setup

1. Get an API key from [Google AI Studio](https://aistudio.google.com/apikey).
2. **Provider: Google Gemini**
3. Paste the API key.
4. **Model**: pick a Gemini preset (e.g. `gemini-3.8-flash`) or type any model your key can access.
5. Click **Test Connection**.

### Notes

- Uses the Gemini API directly with your key; it is not tied to a Gemini CLI or Code Assist subscription.
- Same key-storage and privacy properties as OpenAI.

## Custom (OpenAI-compatible)

Connect any service that speaks the OpenAI chat completions API, such as OpenRouter, Together, Groq, or a self-hosted vLLM or LM Studio server.

### Setup

1. **Provider: Custom (OpenAI-compatible)**
2. **Base URL**: the endpoint root that serves `/chat/completions`, for example `https://openrouter.ai/api/v1`.
3. **API Key**: paste it if the endpoint requires one. Leave it empty for an endpoint without auth.
4. **Model**: type the model ID, for example `openai/gpt-4o-mini` on OpenRouter. When the endpoint answers `/models`, its catalogue appears as suggestions while you type.
5. Click **Test Connection**.

### Notes

- The model must support tool calling and JSON schema output. The inline menu edits through tool calls, and writing tools ask for structured answers. On OpenRouter, check the model's supported parameters for `tools` and `structured_outputs`.
- Errors name the endpoint's host, for example "Your openrouter.ai API key was rejected".
- Same key-storage and privacy properties as OpenAI. Requests go from your device to the endpoint you entered.
- **Test Connection** asks the endpoint for its model list (`<Base URL>/models`) with your key, so a wrong URL or key fails the test. An endpoint that does not serve `/models` fails the test even when its chat requests work.

## Test Connection

The button asks the provider for its model list (`<Base URL>/models`), sending your API key when the provider takes one. The test passes when the list comes back. It does not check the selected model: a model name the provider does not serve fails on the first AI request.

A status indicator (green / yellow / red) shows the most recent test result.

## Switching Providers

You can change provider at any time. Memory of past prompts is local — switching doesn't carry conversation state.

memrynote runs no background AI server. Each inline AI request goes from the editor to the app's native process, which reads the current settings, adds your key, and sends the request to the provider. A change to provider, model, base URL, or API key applies to the next request. Open notes pick up the change, including turning inline AI on, without restarting the app.

## Where Keys Live

API keys are stored in your operating system's keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux), one entry per vault and provider. A custom endpoint's key belongs to its base URL. They:

- Never appear in the vault's files, its settings database, or sync items
- Are read only by the app's native process, which adds them to requests to the provider; the window that shows the settings sees a masked value

<!-- legacy:start -->

This section is for readers who used the Electron version of memrynote, the desktop app released before this one.

Your API key carries over from the Electron version, which saved it in the vault's settings database. The first launch after the update moves those settings, and the first time the app reads them it moves the key into the keychain for the provider they select. The Electron version used one key for every provider, so after the move, switching to another provider asks for that provider's key. If Ollama was selected, the key belongs to no provider: enter it again after you choose a cloud provider. If the keychain is locked, the AI settings still open and save, and Ollama keeps working; saving a new key and testing a cloud provider wait until you unlock it.

<!-- legacy:end -->

Rotating a key in the provider's dashboard requires updating it here too.

## Agent Chat built-in model

Agent Chat's built-in model connection is configured separately, under
[Agent Permissions](/user-guide/settings#agent-permissions). It accepts any OpenAI-compatible base
URL, model name, and API key. Two controls change how a reasoning model such as DeepSeek thinks:

- **Effort** in the prompt bar sets reasoning depth per turn. **Default** sends nothing extra;
  **High** and **Max** send `reasoning_effort: "high"` or `"max"`.
- **Thinking** in the connection settings. **Default** sends nothing extra; **Off** sends
  `thinking: {"type": "disabled"}` for faster, cheaper answers.

Both controls are hidden for the Ollama preset. Leave them at **Default** for a server that does not
know these fields, since some servers reject a request with fields they do not recognise.

The built-in model connection has the memrynote vault tools only: no shell, no files outside the
vault, and no web search. [Agent Backends](/user-guide/ai/agent-backends) compares it with Claude
Code, Codex and Antigravity.

## Troubleshooting

| Symptom                                    | Likely cause                                                         |
| ------------------------------------------ | -------------------------------------------------------------------- |
| "Cannot connect" with Ollama               | Ollama not running; check `http://localhost:11434/v1/models`         |
| "Unauthorized" with a cloud provider       | Wrong key, expired, or rate-limited                                  |
| "Model not found"                          | Model name typo or not pulled (Ollama) / not enabled in your account |
| Test passes but inline menu doesn't appear | AI Inline toggle off in settings                                     |

## See Also

- [Inline AI Menu](/user-guide/ai/inline-menu)
- [Agent Backends](/user-guide/ai/agent-backends)
- [Voice Transcription](/user-guide/ai/voice-transcription)
- [Embeddings & Semantic Search](/user-guide/ai/embeddings-search)
