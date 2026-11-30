//! `vault_desktop_describe`: Electron's `describeDesktopOperation`
//! (`agent/mcp/tools/desktop-api-describe.ts`). `desktop-ops.json` holds what it returns for each
//! operation, with the sentence of `agent-desktop-api-summaries.ts` as `summary`; the file
//! drops the `$schema` of `args_schema`, which the reply puts back.

use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::arg;
use crate::agent::mcp::{DESKTOP_OPS_JSON, ToolError, ToolErrorCode};

pub const TOOL: &str = "vault_desktop_describe";

/// The dialect `z.toJSONSchema` names in Electron's `args_schema`.
const SCHEMA_DIALECT: &str = "https://json-schema.org/draft/2020-12/schema";

#[derive(Deserialize)]
struct OpsFile {
    operations: Vec<Op>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Op {
    operation: String,
    summary: String,
    tool: String,
    call: String,
    requires_approval: bool,
    params: Value,
    args_schema: Map<String, Value>,
}

static OPS: LazyLock<Vec<Op>> = LazyLock::new(|| {
    #[allow(clippy::expect_used)] // embedded at build time; the describe tests load it
    let file: OpsFile = serde_json::from_str(DESKTOP_OPS_JSON).expect("desktop-ops.json parses");
    file.operations
});

/// One operation in full, or every operation's call shape.
pub fn call(args: &Value) -> Result<Value, ToolError> {
    let Some(operation) = arg(args, "operation") else {
        let operations: Vec<Value> = OPS
            .iter()
            .map(|op| json!({ "operation": op.operation, "tool": op.tool, "call": op.call }))
            .collect();
        return Ok(json!({ "operations": operations }));
    };
    let op = OPS
        .iter()
        .find(|op| op.operation == operation)
        .ok_or_else(|| {
            ToolError::new(
                ToolErrorCode::Validation,
                format!("Unknown desktop API operation {operation:?}."),
            )
        })?;
    let mut args_schema = Map::new();
    args_schema.insert("$schema".into(), SCHEMA_DIALECT.into());
    args_schema.extend(op.args_schema.clone());
    Ok(json!({
        "operation": op.operation,
        "summary": op.summary,
        "tool": op.tool,
        "call": op.call,
        "requires_approval": op.requires_approval,
        "params": op.params,
        "args_schema": args_schema,
    }))
}
