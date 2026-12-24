use serde_json::{Value, json};

use super::export_input;
use crate::agent::mcp::{ToolError, ToolErrorCode};

fn refused(result: Result<Value, ToolError>) -> String {
    let error = result.expect_err("the export ran");
    assert_eq!(error.code, ToolErrorCode::Validation, "{}", error.message);
    assert!(
        error.message.ends_with("Nothing was run."),
        "{}",
        error.message
    );
    error.message
}

#[test]
fn valid_export_input_passes_without_output_path() {
    for (operation, input) in [
        (
            "notes.exportPdf",
            json!({ "noteId": "n1", "pageSize": "A4" }),
        ),
        ("notes.exportHtml", json!({ "noteId": "n1" })),
    ] {
        let call = json!({ "operation": operation, "args": [input] });
        assert_eq!(export_input(&call).unwrap(), input);
    }
}

#[test]
fn output_path_is_refused_for_pdf_and_html() {
    for operation in ["notes.exportPdf", "notes.exportHtml"] {
        for output in [json!("/tmp/plan.html"), json!(""), Value::Null] {
            let call = json!({
                "operation": operation,
                "args": [{ "noteId": "n1", "outputPath": output }],
            });
            let message = refused(export_input(&call));
            assert!(message.contains("outputPath"), "{message}");
        }
    }
}

#[test]
fn missing_or_non_object_argument_is_refused() {
    for args in [json!([]), json!(["n1"]), json!([null])] {
        let call = json!({ "operation": "notes.exportHtml", "args": args });
        refused(export_input(&call));
    }
}
