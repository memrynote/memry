//! The agent commands and events.

macro_rules! agent {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::agent::agent_accept_disclosure::<Wry>,
            crate::commands::agent::agent_edit_trust_list::<Wry>,
            crate::commands::agent::agent_get_disclosure_state::<Wry>,
            crate::commands::agent::agent_get_local_provider_settings::<Wry>,
            crate::commands::agent::agent_get_preferences::<Wry>,
            crate::commands::agent::agent_get_tool_call::<Wry>,
            crate::commands::agent::agent_get_tool_grants::<Wry>,
            crate::commands::agent::agent_list_local_models::<Wry>,
            crate::commands::agent::agent_probe_local_provider::<Wry>,
            crate::commands::agent::agent_set_local_provider_settings::<Wry>,
            crate::commands::agent::agent_set_preferences::<Wry>,
            crate::commands::agent::agent_test_local_provider::<Wry>,
            crate::commands::agent_backends::agent_clear_memory::<Wry>,
            crate::commands::agent_backends::agent_get_backend_statuses::<Wry>,
            crate::commands::agent_backends::agent_list_backend_models::<Wry>,
            crate::commands::agent_chat::agent_approve_tool::<Wry>,
            crate::commands::agent_chat::agent_cancel_turn::<Wry>,
            crate::commands::agent_chat::agent_create_conversation::<Wry>,
            crate::commands::agent_chat::agent_get_conversation::<Wry>,
            crate::commands::agent_chat::agent_get_message::<Wry>,
            crate::commands::agent_chat::agent_get_window_id::<Wry>,
            crate::commands::agent_chat::agent_list_conversations::<Wry>,
            crate::commands::agent_chat::agent_load_conversation::<Wry>,
            crate::commands::agent_chat::agent_send_turn::<Wry>,
            crate::commands::agent_chat::agent_set_stream_target::<Wry>,
            crate::commands::agent_mcp::agent_mcp_get_request::<Wry>,
            crate::commands::agent_mcp::agent_mcp_get_status::<Wry>,
            crate::commands::agent_mcp::agent_mcp_respond::<Wry>,
            crate::commands::agent_mcp::agent_mcp_rotate_token::<Wry>,
            crate::commands::agent_preview::agent_preview_diff::<Wry>,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::AgentConversationUpdatedEvent,
            crate::events::AgentConversationsChangedEvent,
            crate::events::AgentEventEmittedEvent,
            crate::events::AgentMcpRequestedEvent,
            crate::events::AgentMessageUpsertedEvent,
            crate::events::AgentTurnEndedEvent,
        ] $($chain)*)
    };
}
