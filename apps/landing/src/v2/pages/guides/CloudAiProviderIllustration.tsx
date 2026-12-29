import './cloud-ai-provider-illustration.css'

const frames = {
  provider: {
    caption: 'The provider picker in the Models tab',
    alt: 'The Model row opens a menu with OpenAI, Anthropic, and Google Gemini alongside the local and custom choices.'
  },
  key: {
    caption: 'Empty API Key field. No connection is shown.',
    alt: 'OpenAI and a model preset are selected. The API Key field is empty, the status says Not connected, and Test is disabled.'
  }
}

export function CloudAiProviderIllustration({ frame }: { frame: keyof typeof frames }) {
  const choosing = frame === 'provider'
  const { caption, alt } = frames[frame]

  return (
    <figure className="cloud-ai-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{caption}</span>
        <span className="sr-only">{alt}</span>
      </figcaption>
      <div className="cloud-ai-window" aria-hidden="true">
        <div className="cloud-ai-toolbar">Settings › AI Assistant</div>
        <div className="cloud-ai-content">
          <div className="cloud-ai-controls">
            <strong className="cloud-ai-chip">Models</strong>
            <span>Agents</span>
            <span>Connect</span>
          </div>
          <p className="cloud-ai-group">Inline editing</p>
          <div className="cloud-ai-row">
            <strong>Enabled</strong>
            <span className="cloud-ai-chip">On</span>
          </div>
          <div className="cloud-ai-row">
            <strong>Model</strong>
            <div className="cloud-ai-controls">
              <span className="cloud-ai-field">OpenAI ▾</span>
              {!choosing && <code className="cloud-ai-field">gpt-6.1-sol ▾</code>}
            </div>
          </div>
          {choosing ? (
            <div className="cloud-ai-menu">
              <span>Ollama (Local)</span>
              <strong className="cloud-ai-chip">OpenAI</strong>
              <span>Anthropic</span>
              <span>Google Gemini</span>
              <span>Custom (OpenAI-compatible)</span>
            </div>
          ) : (
            <>
              <div className="cloud-ai-row">
                <div>
                  <strong>API Key</strong>
                  <p className="cloud-ai-hint">Stored locally, sent only to the provider</p>
                </div>
                <span className="cloud-ai-field">Enter OpenAI API key</span>
              </div>
              <div className="cloud-ai-row">
                <span>Not connected</span>
                <span className="cloud-ai-field cloud-ai-disabled">Test</span>
              </div>
            </>
          )}
        </div>
      </div>
    </figure>
  )
}
