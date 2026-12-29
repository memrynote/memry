import {
  Bot,
  CalendarDays,
  Check,
  ChevronRight,
  Expand,
  History,
  Plus,
  Receipt
} from 'lucide-react'
import './agent-chat-illustration.css'

const scenes = {
  create: 'The plus icon in the Agent sidebar has the tooltip New conversation.',
  history: 'Conversation history shows New conversation with a check mark beside the active chat.'
}

export function AgentChatIllustration({ frame }: { frame: keyof typeof scenes }) {
  const showHistory = frame === 'history'

  return (
    <figure className="agent-chat-illustration">
      <figcaption>
        <strong>Illustration · synthetic data</strong>
        <span>{scenes[frame]}</span>
      </figcaption>
      <div className="agent-chat-window" aria-hidden="true">
        <div className="agent-chat-trail">
          Harbor <ChevronRight /> Receipt copy
        </div>
        <div className="agent-chat-split">
          <div className="agent-chat-note">
            <Receipt className="agent-chat-note-icon" />
            <strong>Receipt copy</strong>
            <p>Oak Bakery · Paid</p>
            <p>Collect at 10:30. Show this to Jo at the market counter.</p>
          </div>
          <div className="agent-chat-panel">
            <div className="agent-chat-toolbar">
              <CalendarDays />
              <span className="agent-chat-tab">
                <Bot /> Agent
              </span>
              <div className="agent-chat-actions">
                <span className={showHistory ? undefined : 'agent-chat-highlight'}>
                  <Plus />
                </span>
                {showHistory && (
                  <span>
                    <Expand />
                  </span>
                )}
                <span className={showHistory ? 'agent-chat-highlight' : undefined}>
                  <History />
                </span>
              </div>
            </div>
            <div className="agent-chat-body">
              {showHistory ? (
                <>
                  <div className="agent-chat-menu">
                    <span>New conversation</span>
                    <Check />
                  </div>
                  <strong>New conversation</strong>
                </>
              ) : (
                <span className="agent-chat-tooltip">New conversation</span>
              )}
              <div className="agent-chat-composer">
                Do anything with memrynote... @ to mention notes, tasks, and events
              </div>
            </div>
          </div>
        </div>
      </div>
    </figure>
  )
}
