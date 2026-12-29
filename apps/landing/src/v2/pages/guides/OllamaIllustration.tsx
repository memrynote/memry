import { Check, ChevronDown } from 'lucide-react'

const frames = {
  provider: {
    description:
      'In AI & Agents settings, Models is selected. The Inline editing provider menu is open with Ollama (Local) selected.',
    caption: 'Choose Ollama (Local) in Inline editing, not in the Agents tab.'
  },
  connection: {
    description:
      'Inline editing shows Ollama (Local), the example model llama3.2, and http://localhost:11434/v1. The status is Not connected beside Test.',
    caption: 'The preset shown is an example. This is the view before testing the connection.'
  }
}

export function OllamaIllustration({ frame }: { frame: keyof typeof frames }) {
  const { description, caption } = frames[frame]
  const selectingProvider = frame === 'provider'
  return (
    <figure className="ollama-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{description}</span>
      </figcaption>
      <div className="ollama-window">
        <div aria-hidden="true">
          <div className="ollama-chrome">Settings / AI &amp; Agents</div>
          <div className="ollama-settings">
            <div className="ollama-controls ollama-tabs">
              <strong>Models</strong>
              <span>Agents</span>
              <span>Connect</span>
            </div>
            <p className="ollama-group">Inline editing</p>
            <div className="ollama-row">
              <strong>Enabled</strong>
              <span className="ollama-switch">
                <Check size={13} />
              </span>
            </div>
            <div className="ollama-row">
              <strong>Model</strong>
              <div className="ollama-controls">
                <span className="ollama-control" data-selected={selectingProvider || undefined}>
                  Ollama (Local) <ChevronDown size={13} />
                </span>
                {!selectingProvider && (
                  <span className="ollama-control">
                    <code>llama3.2</code> <ChevronDown size={13} />
                  </span>
                )}
              </div>
              {selectingProvider && (
                <div className="ollama-menu">
                  <strong>
                    <Check size={13} /> Ollama (Local)
                  </strong>
                  <span>OpenAI</span>
                  <span>Anthropic</span>
                  <span>Google Gemini</span>
                  <span>Custom (OpenAI-compatible)</span>
                </div>
              )}
            </div>
            {!selectingProvider && (
              <div className="ollama-row">
                <strong>Ollama URL</strong>
                <div className="ollama-controls">
                  <span className="ollama-control">
                    <code>http://localhost:11434/v1</code>
                  </span>
                  <span className="ollama-status">Not connected</span>
                  <span className="ollama-control">Test</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </figure>
  )
}
