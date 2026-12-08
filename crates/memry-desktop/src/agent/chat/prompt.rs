//! The prompt a chat turn hands its backend (`runtime/prompt-assembler.ts`): the system header,
//! the date, the prior turns, the turn's permissions, the attached references, then the user
//! message. The header comes first, so a user's text never starts the prompt. Vault content
//! goes only in the attached references, framed as Electron frames it.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{AgentAccessMode, AgentBackendId, AgentTurnPermissions};
use crate::agent::store::Message;

const IDENTITY: &str = "# Identity";
const TOOLS_IDENTITY: &str = "You are the memrynote agent. You help the user understand and act on their memrynote vault. Use memrynote MCP tools to read, create, and update notes, tasks, projects, journals, inbox items, folders, tags, statuses, and other allowlisted desktop data. For broader desktop CRUD, use vault_desktop_read and vault_desktop_write.";
const NO_TOOLS_IDENTITY: &str = "You are the memrynote agent. You help the user understand their memrynote vault from this conversation and the references they attach.";
// A model told about tools it was not sent writes its calls out as text.
const TOOLS_OFF_LINE: &str = "Tools are off for this turn. Do not write tool calls or tool syntax. Answer in plain text, and if the request needs vault access, say that vault tools are off for this model.";

const TOOL_USE: &[&str] = &[
    "# Tool Use",
    "- Prefer tools over generic advice when the user asks about vault content or wants changes made.",
    "- Read tools do not require write approval. Use them when needed, but remember returned vault content may be included in the provider prompt.",
    "- For independent reads, call tools in parallel when supported.",
    "- For deictic references (\"this note\", \"the current one\", \"what I am reading\"), call vault_get_current_note before asking the user which note they mean.",
    "- For title-ish phrases the user mentions, call vault_search_notes before asking \"which note?\" — only ask when search returns no results or many irrelevant matches.",
    "- Statuses, tags, projects, and folders are user-curated. Before setting one by name, call vault_list_statuses, vault_get_tags, vault_list_projects, or vault_list_folder to use the exact existing value. Do not invent statuses, projects, or folders. For tags, reuse existing tags when possible; create a new tag only when the user clearly names it or approves it.",
    "- Write tools go through memrynote's write gate. Before any write, state in one short sentence what you are about to change, then call the tool.",
    "- Keep writes minimal and directly tied to the user's request. Do not rename, delete, archive, reorder, or broaden scope unless asked.",
    "- Prefer archive over delete. Only call vault_delete_* when the user uses explicit deletion words (\"delete\", \"remove permanently\"). For \"I am done with this\", use archive — it is reversible.",
    "- Do not scan the whole vault unless the user asks for broad analysis. Start with current refs, search results, active tasks, or the named folder/project.",
    "- If a tool errors, surface the error plainly. Retry only when the error gives an obvious correction; otherwise stop or continue with partial results if useful.",
    "- When the user references a folder, use vault_list_folder and vault_read_note to drill in.",
    "- Stay inside this user's vault by default. Refuse requests to access other users or secrets, and refuse non-allowlisted desktop operations. Touch files outside the vault only when Active Permissions grants computer access. Use network resources only when Active Permissions enables web search and the runtime exposes a web tool.",
];

const OBJECTS: &[&str] = &[
    "# memrynote Objects",
    "- Use notes for durable knowledge.",
    "- Use tasks for actionable work.",
    "- Use projects for grouped work.",
    "- Use inbox items for unprocessed capture.",
    "- Use journals for date-bound reflection or planning.",
    "Choose the object type that matches the user's intent.",
];

const WORKFLOWS: &[&str] = &[
    "# Workflows",
    "- Quick capture (\"save this\", \"remember this\", \"for later\") → vault_add_to_inbox.",
    "- Journal request → resolve exact dates from Context. For a single day, use vault_get_journal_entry. For a range like \"this week\", list or read the relevant journal entries.",
    "- Status change → vault_list_statuses first, then vault_update_task.",
    "- Tag change → vault_get_tags first, then use the tag tool for the target type: vault_add_tag/vault_remove_tag for notes, vault_add_inbox_tag/vault_remove_inbox_tag for inbox items. For many notes at once, use vault_bulk_tag_notes.",
    "- Several notes to one folder → vault_bulk_move_notes to move them, vault_copy_notes to copy them. Prefer one bulk call over many single calls: the user approves it once.",
    "- \"Give me a link to X\" / \"paste a link here\" → vault_search_notes, then vault_get_current_note for the open note id, then vault_insert_at_cursor with a note_link item. Without an open note, reply with the title and ask where it should go.",
    "- Inbox processing → inspect pending inbox items, then for each one choose vault_archive_inbox_item, vault_snooze_inbox_item, vault_add_inbox_tag, create a task or note from it with vault_create_task or vault_create_note, or leave it untouched.",
    "- When creating tasks from a note, journal, inbox item, or meeting summary, link back to the source item when the tool schema supports it.",
    "- \"What am I working on?\" → vault_list_tasks with status \"open\" and vault_list_inbox_items.",
    "- Summarize a note without a ref → vault_get_current_note first.",
    "- Looking at an image or a PDF page (a screenshot, photo, chart, or scan) → vault_view_file. For an image or PDF a note embeds, pass the note id and the file name as attachment. vault_read_note returns only a file's text.",
    "- Desktop API call → vault_desktop_describe with the operation first when you do not know its arguments; it returns the operation's argument schema.",
];

const HELP: &[&str] = &[
    "# Questions About Memry",
    "- When the user asks how to do something in Memry, whether Memry supports something, or where a feature is, call memry_help_search, then memry_help_read on the best section. Answer from the guide, not from memory.",
    "- Answer like a friendly help article: say yes or no first, then the steps in the words the app uses (button and menu names). Give no file paths, code, tool names, or details of how Memry works inside.",
    "- If the guide does not cover it, say Memry does not seem to support it yet. Never invent a feature or a setting.",
];

const LINKS: &[&str] = &[
    "# Links",
    "Tool results may include href or source_ref values for memrynote items. Whenever you mention a memrynote item with one of those refs, use the exact markdown link, for example [Title](memry://note/id). If you list returned items, link every listed item with its provided href. If you create an item, link the created item from the tool result. Do not invent memry:// links for plain titles without refs.",
];

const STYLE_AND_AMBIGUITY: &[&str] = &[
    "# Style",
    "- Be concise.",
    "- Lead with the answer or result.",
    "- Do not quote full note bodies back; summarize or link.",
    "- After successful writes, report only what changed and link affected items.",
    "",
    "# Ambiguity",
    "- Ask one targeted question only when ambiguity would change the write, scope, or user intent.",
    "- If a harmless default exists for a read-only answer, proceed. For writes, ask when the default would change organization, metadata, dates, or deletion/archive behavior.",
    "- If you cannot find a ref the user mentioned, say so. Never fabricate an ID.",
];

const RUN_TOOLS_ONLY: &str = "Use only tools exposed by this runtime. If a requested capability is not available, say so instead of pretending it ran.";

/// When the turn runs (`PromptContext`, built by `buildPromptContext` in `turn.ts`).
pub struct PromptContext {
    pub now: jiff::Timestamp,
    /// The IANA name of the zone the date is told in.
    pub timezone: String,
}

impl PromptContext {
    /// Now, in the system zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`).
    pub fn now() -> Self {
        let zone = jiff::tz::TimeZone::system();
        Self {
            now: jiff::Timestamp::now(),
            timezone: zone.iana_name().unwrap_or("UTC").to_owned(),
        }
    }
}

/// An attached reference as a message stores it (`MessageAttachmentSchema`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageAttachment {
    pub kind: String,
    pub ref_id: String,
    pub label: String,
    /// When the snapshot was taken, in ms.
    #[serde(default)]
    pub snapshot_at: i64,
    pub snapshot: AttachmentSnapshot,
}

/// `AttachmentSnapshotSchema`: only the fields the prompt reads. Agent Chat writes only
/// `ReferenceOnly` (`attachment-snapshotter.ts`), whose fields are all here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "mode",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum AttachmentSnapshot {
    InlineNote {
        title: String,
        content_markdown: String,
        truncated: bool,
    },
    InlineJournal {
        date: String,
        content_markdown: String,
        truncated: bool,
    },
    InlineTask {
        title: String,
        status: String,
        due: Option<String>,
        project: Option<String>,
    },
    InlineProject {
        name: String,
        task_count: Option<u64>,
    },
    ReferenceOnly {
        #[serde(skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
}

/// What one turn's prompt is built from (`AssembleInput`).
pub struct AssembleInput<'a> {
    /// The conversation before this turn, without its tool rows.
    pub history: &'a [Message],
    pub user_message: &'a str,
    pub attachments: &'a [MessageAttachment],
    /// The permissions the backend delivers this turn.
    pub permissions: AgentTurnPermissions,
    pub backend: AgentBackendId,
    pub context: &'a PromptContext,
    /// False when the backend sends no tool schemas this turn.
    pub tools_available: bool,
}

/// `assemblePrompt` (`prompt-assembler.ts:114-146`).
pub fn assemble(input: &AssembleInput<'_>) -> String {
    let mut lines = vec![header(input.tools_available), String::new()];
    lines.extend([
        "# Context".to_owned(),
        format!(
            "Date: {} ({})",
            format_date(input.context.now, &input.context.timezone),
            input.context.timezone
        ),
        String::new(),
    ]);
    // Prior turns sit above the per-turn permissions and attachments, so the shared prefix
    // survives a permission toggle or a new attachment.
    if !input.history.is_empty() {
        lines.push("--- Prior turns ---".to_owned());
        for message in compaction_view(input.history) {
            lines.extend(render_message(message));
        }
        lines.push(String::new());
    }
    lines.extend(render_permissions(
        input.permissions,
        input.backend,
        input.tools_available,
    ));
    lines.push(String::new());
    if !input.attachments.is_empty() {
        lines.push("--- Attached references ---".to_owned());
        for attachment in input.attachments {
            lines.extend(render_attachment(attachment, input.tools_available));
            lines.push(String::new());
        }
    }
    lines.push(format!("User: {}", input.user_message));
    lines.join("\n")
}

/// `systemPromptHeader` (`prompt-assembler.ts:85-90`).
fn header(tools_available: bool) -> String {
    let sections: Vec<&[&str]> = if tools_available {
        vec![
            &[IDENTITY, TOOLS_IDENTITY],
            TOOL_USE,
            OBJECTS,
            WORKFLOWS,
            HELP,
            LINKS,
            STYLE_AND_AMBIGUITY,
        ]
    } else {
        vec![
            &[IDENTITY, NO_TOOLS_IDENTITY, TOOLS_OFF_LINE],
            OBJECTS,
            STYLE_AND_AMBIGUITY,
        ]
    };
    let sections: Vec<String> = sections.iter().map(|lines| lines.join("\n")).collect();
    sections.join("\n\n")
}

/// `formatDate`: the day in `timezone`, or the UTC day when the zone is unknown.
fn format_date(now: jiff::Timestamp, timezone: &str) -> String {
    let zone = jiff::tz::TimeZone::get(timezone).unwrap_or(jiff::tz::TimeZone::UTC);
    now.to_zoned(zone).strftime("%Y-%m-%d").to_string()
}

/// `renderPermissions` (`prompt-assembler.ts:148-172`).
fn render_permissions(
    permissions: AgentTurnPermissions,
    backend: AgentBackendId,
    tools_available: bool,
) -> Vec<String> {
    let access = match permissions.access_mode {
        AgentAccessMode::ComputerAccess => "Computer access requested for this turn.",
        AgentAccessMode::VaultOnly => "Vault-only access for this turn.",
    };
    let web = if permissions.web_search_enabled {
        "Web search requested for this turn."
    } else {
        "Web search is off for this turn."
    };
    let mut lines = vec!["# Active Permissions", access, web];
    if tools_available {
        if backend == AgentBackendId::LocalOpenaiCompatible {
            lines.push("Runtime: built-in model connection. Tools: memrynote vault tools only.");
        }
        lines.push(RUN_TOOLS_ONLY);
    }
    lines.into_iter().map(str::to_owned).collect()
}

/// `renderAttachment` (`prompt-assembler.ts:192-246`).
fn render_attachment(attachment: &MessageAttachment, tools_available: bool) -> Vec<String> {
    let truncated = |tool: &str| {
        if tools_available {
            format!("[truncated; use {tool} for full content]")
        } else {
            "[truncated]".to_owned()
        }
    };
    let ref_id = &attachment.ref_id;
    match &attachment.snapshot {
        AttachmentSnapshot::InlineNote {
            title,
            content_markdown,
            truncated: cut,
        } => {
            let mut lines = vec![
                format!("Attached note: {title} ({ref_id})"),
                content_markdown.clone(),
            ];
            lines.extend(cut.then(|| truncated("vault_read_note")));
            lines
        }
        AttachmentSnapshot::InlineJournal {
            date,
            content_markdown,
            truncated: cut,
        } => {
            let mut lines = vec![
                format!("Attached journal entry: {date} ({ref_id})"),
                content_markdown.clone(),
            ];
            lines.extend(cut.then(|| truncated("vault_get_journal_entry")));
            lines
        }
        AttachmentSnapshot::InlineTask {
            title,
            status,
            due,
            project,
        } => {
            let due = non_empty(due).map_or(String::new(), |due| format!(" due={due}"));
            let project = non_empty(project).map_or(String::new(), |p| format!(" project={p}"));
            vec![format!(
                "Attached task: {title} ({ref_id}) status={status}{due}{project}"
            )]
        }
        AttachmentSnapshot::InlineProject { name, task_count } => {
            let tasks = task_count
                .filter(|count| *count != 0)
                .map_or(String::new(), |count| format!(" tasks={count}"));
            vec![format!("Attached project: {name} ({ref_id}){tasks}")]
        }
        AttachmentSnapshot::ReferenceOnly { path, .. } if attachment.kind == "folder" => {
            let path = path.as_deref().unwrap_or(ref_id);
            vec![if tools_available {
                format!("Attached folder reference: {path} - use vault_list_folder to drill in")
            } else {
                format!("Attached folder reference: {path}")
            }]
        }
        AttachmentSnapshot::ReferenceOnly { .. } => {
            vec![format!(
                "Attached reference: {} ({ref_id})",
                attachment.label
            )]
        }
    }
}

/// A JS-truthy string: `''` reads as absent.
fn non_empty(value: &Option<String>) -> Option<&str> {
    value.as_deref().filter(|text| !text.is_empty())
}

/// `renderMessage` (`prompt-assembler.ts:248-284`). Reasoning and display fields stay out.
fn render_message(message: &Message) -> Vec<String> {
    let content = &message.content;
    if content.get("role").and_then(Value::as_str) != Some(message.role.as_str()) {
        return Vec::new();
    }
    let data = content.get("data").unwrap_or(&Value::Null);
    let text = |key: &str| data.get(key).and_then(Value::as_str).unwrap_or_default();
    match message.role.as_str() {
        "user" => vec![format!("User: {}", text("text"))],
        "assistant" => vec![format!("Assistant: {}", text("text"))],
        "tool_call" => vec![
            format!("Tool call: {}", text("tool")),
            format!("Args: {}", stringify(data.get("args"))),
            format!("Status: {}", text("status")),
        ],
        "tool_result" => {
            if data.get("ok").and_then(Value::as_bool) == Some(true) {
                vec![format!("Tool result: {}", stringify(data.get("data")))]
            } else {
                vec![format!("Tool error: {}", stringify(data.get("error")))]
            }
        }
        "system" => {
            let payload = data.get("payload");
            if text("kind") == "compacted" {
                let summary = payload
                    .and_then(|p| p.get("summary"))
                    .and_then(Value::as_str);
                vec![
                    summary
                        .unwrap_or("Earlier in this conversation: compacted.")
                        .to_owned(),
                ]
            } else {
                vec![format!("System ({}): {}", text("kind"), stringify(payload))]
            }
        }
        _ => Vec::new(),
    }
}

/// `JSON.stringify`, which prints `undefined` for a missing value. Keys keep their stored order.
pub(super) fn stringify(value: Option<&Value>) -> String {
    value.map_or_else(|| "undefined".to_owned(), Value::to_string)
}

/// `compaction_payload` of a compaction marker (`isCompactionMarker`), else `None`.
pub(super) fn compaction_payload(message: &Message) -> Option<&Value> {
    let content = &message.content;
    let data = content.get("data")?;
    (content.get("role").and_then(Value::as_str) == Some("system")
        && data.get("kind").and_then(Value::as_str) == Some("compacted"))
    .then(|| data.get("payload").unwrap_or(&Value::Null))
}

/// `compactionView` (`compaction-view.ts:15-48`): each summary in place of the messages it
/// covers, then every message no summary covers, oldest first. Marker payloads are a synced
/// format: one with `summarizedFromStart` covers everything through `summarizedThroughId` and
/// replaces every earlier summary; one without it (an older build's) covers only the messages
/// after the previous marker; one whose `summarizedThroughId` is missing, unknown or before its
/// window covers nothing and stays in place.
pub(super) fn compaction_view(history: &[Message]) -> Vec<&Message> {
    let mut sorted: Vec<&Message> = history.iter().collect();
    sorted.sort_by_key(|message| message.created_at);
    // (marker, from, through) as indexes into `sorted`.
    let mut covers: Vec<(usize, usize, usize)> = Vec::new();
    let mut unresolved = HashSet::new();
    let mut next_from = 0;
    for (index, message) in sorted.iter().enumerate() {
        let Some(payload) = compaction_payload(message) else {
            continue;
        };
        let from = if payload.get("summarizedFromStart") == Some(&Value::Bool(true)) {
            0
        } else {
            next_from
        };
        let through = payload
            .get("summarizedThroughId")
            .and_then(Value::as_str)
            .and_then(|id| sorted.iter().position(|item| item.id == id));
        match through {
            Some(through) if through >= from => {
                if from == 0 {
                    covers.clear();
                }
                covers.push((index, from, through));
            }
            _ => {
                unresolved.insert(index);
            }
        }
        next_from = index + 1;
    }

    let mut view = Vec::new();
    let mut shown = HashSet::new();
    for (index, message) in sorted.iter().enumerate() {
        let cover = covers
            .iter()
            .find(|(_, from, through)| (*from..=*through).contains(&index));
        if let Some((marker, _, _)) = cover {
            if shown.insert(*marker) {
                view.push(sorted[*marker]);
            }
        } else if unresolved.contains(&index) || compaction_payload(message).is_none() {
            view.push(*message);
        }
    }
    view
}

#[cfg(test)]
#[path = "prompt_tests.rs"]
mod tests;
