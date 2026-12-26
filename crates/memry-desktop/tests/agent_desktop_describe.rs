//! `vault_desktop_describe` behind the tool registry (Step 28): Electron's
//! `describeDesktopOperation` (`agent/mcp/tools/desktop-api-describe.ts`). `desktop-ops.json` is
//! what that function returns for each operation, its `summary` from Electron's
//! `agent-desktop-api-summaries.ts`, so every operation's reply is held to its entry.

use std::sync::Arc;

use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::tools::DesktopToolHost;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::Session;
use serde_json::{Value, json};

use crate::device_key;

const DESKTOP_OPS: &str =
    include_str!("../../../packages/contracts/test-vectors/agent-mcp/desktop-ops.json");

/// The registry over a host whose session has no vault open: describe reads no vault.
fn registry() -> (tempfile::TempDir, ToolRegistry) {
    let dir = tempfile::tempdir().unwrap();
    let config = AppConfig::load(dir.path().join("memry-config.json"));
    let session = Session::new(VaultRegistry::new(Arc::new(config)));
    let host = DesktopToolHost::new(session, "vault".to_owned(), device_key::with_device_key());
    (dir, ToolRegistry::new(Arc::new(host)))
}

async fn describe(registry: &ToolRegistry, args: Value) -> Value {
    let result = registry
        .call(
            "vault_desktop_describe",
            args.as_object().cloned(),
            &CallContext::default(),
        )
        .await;
    assert_ne!(result.is_error, Some(true), "{result:?}");
    result.structured_content.unwrap()
}

fn operations() -> Vec<Value> {
    let file: Value = serde_json::from_str(DESKTOP_OPS).unwrap();
    file["operations"].as_array().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn describe_answers_each_operation_with_electrons_summary_and_schema() {
    let (_dir, registry) = registry();
    for op in operations() {
        let mut args_schema = json!({ "$schema": "https://json-schema.org/draft/2020-12/schema" });
        args_schema
            .as_object_mut()
            .unwrap()
            .extend(op["argsSchema"].as_object().unwrap().clone());
        let reply = describe(&registry, json!({ "operation": op["operation"] })).await;
        assert_eq!(
            reply,
            json!({
                "operation": op["operation"],
                "summary": op["summary"],
                "tool": op["tool"],
                "call": op["call"],
                "requires_approval": op["requiresApproval"],
                "params": op["params"],
                "args_schema": args_schema,
            }),
            "{}",
            op["operation"]
        );
    }
}

/// The text of `agent-desktop-api-summaries.ts` and Electron's `read-tools.test.ts`.
#[tokio::test(flavor = "multi_thread")]
async fn describe_summary_is_electrons_sentence() {
    let (_dir, registry) = registry();
    let reply = describe(
        &registry,
        json!({ "operation": "notes.ensurePropertyDefinition" }),
    )
    .await;
    assert_eq!(
        reply["summary"],
        "Define a status, select or multiselect property if it does not exist yet."
    );
    let reply = describe(&registry, json!({ "operation": "notes.get" })).await;
    assert_eq!(
        reply["summary"],
        "Read a note by id: its markdown content, frontmatter, tags and metadata."
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn describe_without_operation_lists_every_call_shape_in_order() {
    let (_dir, registry) = registry();
    let reply = describe(&registry, json!({})).await;
    let expected: Vec<Value> = operations()
        .iter()
        .map(|op| json!({ "operation": op["operation"], "tool": op["tool"], "call": op["call"] }))
        .collect();
    assert_eq!(reply, json!({ "operations": expected }));
}
