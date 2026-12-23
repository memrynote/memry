use std::sync::Arc;

use super::*;
use crate::crdt::comments::extract_comments;
use crate::crdt::{
    compact::fold_compacted,
    registry::{Document, DocumentRegistry},
    update_log,
};
use crate::markdown::convert::{api::Converter, canonical::BODY_FRAGMENT};
use crate::markdown::convert::{
    api::ReplaceOptions,
    apply::{CriticMarks, ReplaceOutcome},
    roots::{CRITIC_MARKUP_MARKS_ARRAY, read_array_json},
};
use crate::markdown::pm::model::json_to_any;
use crate::markdown::schema::callout_types::CalloutTypes;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::json;
use yrs::{Array, Assoc, IndexedSequence, Map, Text, WriteTxn, XmlFragment, XmlOut, XmlTextPrelim};

// Yjs 13.6.29, #3531 comment 7969109121. Client 11 packed [comment, suggestion].
const BASE: &str = "AQYLAAcBC3Byb3NlbWlycm9yAwpibG9ja0dyb3VwBwALAAMOYmxvY2tDb250YWluZXIHAAsBAwlwYXJhZ3JhcGgHAAsCBgQACwMR8JCQgCBBbHBoYSBBbHBoYS4IARFjcml0aWNNYXJrdXBNYXJrcwJ2BgJpZHcBYwRraW5kdwdjb21tZW50C3Zpc2libGVUZXh0dwVBbHBoYQVzdGFydH0JA2VuZH0OBGJvZHl3BUNoZWNrdggCaWR3AXMEa2luZHcMc3Vic3RpdHV0aW9uC3Zpc2libGVUZXh0dwVBbHBoYQVzdGFydH0DA2VuZH0IDG9yaWdpbmFsVGV4dHcDT2xkC2FuY2hvclN0YXJ0dgMEdHlwZXYCBmNsaWVudH0LBWNsb2NrfQMEaXRlbXYCBmNsaWVudH0LBWNsb2NrfQcFYXNzb2N9AAlhbmNob3JFbmR2AwR0eXBldgIGY2xpZW50fQsFY2xvY2t9AwRpdGVtdgIGY2xpZW50fQsFY2xvY2t9CwVhc3NvY31BAA==";
const UNDO_A: &str = "AQIWAMQLBgsHBUFscGhhKAEXY3JpdGljTWFya3VwVW5kb0FuY2hvcnMFMTE6MjABdgILYW5jaG9yU3RhcnR2AwR0eXBldgIGY2xpZW50fQsFY2xvY2t9AwRpdGVtdgIGY2xpZW50fRYFY2xvY2t9AAVhc3NvY30ACWFuY2hvckVuZHYDBHR5cGV2AgZjbGllbnR9CwVjbG9ja30DBGl0ZW12AgZjbGllbnR9FgVjbG9ja30EBWFzc29jfUEBCwEHBQ==";
const UNDO_B: &str = "AQIhAMQLBgsHBUFscGhhKAEXY3JpdGljTWFya3VwVW5kb0FuY2hvcnMFMTE6MjABdgILYW5jaG9yU3RhcnR2AwR0eXBldgIGY2xpZW50fQsFY2xvY2t9AwRpdGVtdgIGY2xpZW50fSEFY2xvY2t9AAVhc3NvY30ACWFuY2hvckVuZHYDBHR5cGV2AgZjbGllbnR9CwVjbG9ja30DBGl0ZW12AgZjbGllbnR9IQVjbG9ja30EBWFzc29jfUEBCwEHBQ==";
// #7925 376b9363f61 captureSuggestionRebind: swap XmlText 11:3 for 66:0,
// retaining generation 11:20 and binding it to the third Alpha.
const REPLACEMENT: &str = "AQNCAEcLAwYEAEIAF/CQkIAgQWxwaGEgQWxwaGEgQWxwaGEuKAEXY3JpdGljTWFya3VwVW5kb0FuY2hvcnMFMTE6MjABdgILYW5jaG9yU3RhcnR2AwR0eXBldgIGY2xpZW50fYIBBWNsb2NrfQAEaXRlbXYCBmNsaWVudH2CAQVjbG9ja30QBWFzc29jfQAJYW5jaG9yRW5kdgMEdHlwZXYCBmNsaWVudH2CAQVjbG9ja30ABGl0ZW12AgZjbGllbnR9ggEFY2xvY2t9FAVhc3NvY31BAQsBAxA=";
const RESOLUTION: &str = "AAELARQB";
const OLD_SAVE: &str = "AQE3AIgLFAJ2BgJpZHcBYwRraW5kdwdjb21tZW50C3Zpc2libGVUZXh0dwVBbHBoYQVzdGFydH0JA2VuZH0OBGJvZHl3B0NoYW5nZWR2BgJpZHcBcwRraW5kdwxzdWJzdGl0dXRpb24LdmlzaWJsZVRleHR3BUFscGhhBXN0YXJ0fQMDZW5kfQgMb3JpZ2luYWxUZXh0dwNPbGQBCwIHBRMC";

fn open(updates: &[&[u8]]) -> Arc<Document> {
    let doc = DocumentRegistry::new("reader", Arc::new(|_, _| {}))
        .get_or_open("note")
        .unwrap();
    for blob in updates {
        doc.apply_durable_update(blob).unwrap();
    }
    doc
}

fn project(doc: &Document, options: &SerializeOptions) -> Option<String> {
    let before = doc.encode_state().unwrap();
    let body =
        Converter::new(CalloutTypes::new([])).serialize_note_body(doc, BODY_FRAGMENT, options);
    assert_eq!(doc.encode_state().unwrap(), before);
    body.map(|b| b.markdown)
}

#[test]
fn remap_winner_survives_log_fold_and_reopen_without_reviving_a_resolution() {
    for (changes, expected) in [
        (vec![UNDO_A], Some(3)),
        (vec![UNDO_A, UNDO_B], Some(8)),
        (vec![UNDO_B, UNDO_A], Some(8)),
        (vec![UNDO_A, RESOLUTION], None),
        (vec![RESOLUTION, UNDO_A], None),
        (vec![UNDO_A, OLD_SAVE], Some(3)),
        (vec![REPLACEMENT], Some(15)),
        (vec![REPLACEMENT, RESOLUTION], None),
        (vec![RESOLUTION, REPLACEMENT], None),
    ] {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::migrations::run_data(&mut conn).unwrap();
        for blob in [BASE, BASE].into_iter().chain(changes) {
            update_log::append_local_update(&conn, "note", &STANDARD.decode(blob).unwrap(), 1)
                .unwrap();
        }
        assert!(fold_compacted(&mut conn, "note").unwrap().is_some());
        let plan = update_log::load_plan(&conn, "note").unwrap();
        let doc = open(&plan.blobs());
        let comments = extract_comments(&doc).unwrap();
        let suggestion = comments.iter().find(|m| m.id == "s");
        assert_eq!(
            suggestion.map(|m| (m.start, m.end)),
            expected.map(|start| (start as u32, start as u32 + 5))
        );
        for options in [
            SerializeOptions::default(),
            SerializeOptions {
                read_file_body: Some(&|| Ok(Some("𐐀 {~~Old~>Alpha~~} Alpha.".into()))),
                ..Default::default()
            },
        ] {
            let md = project(&doc, &options).unwrap();
            let parsed = parse_critic_markup(&md);
            let suggestions: Vec<_> = parsed
                .marks
                .iter()
                .filter(|m| m.kind == CriticMarkupKind::Substitution)
                .map(|m| m.start)
                .collect();
            assert_eq!(
                suggestions,
                expected.into_iter().collect::<Vec<_>>(),
                "{md}"
            );
        }
    }
}

#[test]
fn malformed_winner_never_falls_back_to_valid_inline_or_offsets() {
    let doc = open(&[&STANDARD.decode(BASE).unwrap()]);
    doc.write(|txn| {
        txn.get_or_insert_map("criticMarkupUndoAnchors")
            .insert(txn, "11:20", false);
    })
    .unwrap();
    assert!(project(&doc, &SerializeOptions::default()).is_none());
    assert!(extract_comments(&doc).unwrap().iter().all(|m| m.id != "s"));
}

#[test]
fn undefined_inline_endpoint_is_not_a_legacy_suggestion() {
    let doc = open(&[&STANDARD.decode(BASE).unwrap()]);
    doc.write(|txn| {
        let array = txn.get_array(CRITIC_MARKUP_MARKS_ARRAY).unwrap();
        let Some(yrs::Out::Any(yrs::Any::Map(mut mark))) = array.get(txn, 1) else {
            unreachable!()
        };
        let fields = Arc::make_mut(&mut mark);
        fields.remove("anchorEnd");
        fields.insert("anchorStart".into(), yrs::Any::Undefined);
        array.remove(txn, 1);
        array.push_back(txn, yrs::Any::Map(mark));
    })
    .unwrap();
    assert!(project(&doc, &SerializeOptions::default()).is_none());
}

#[test]
fn a_bad_pair_cannot_borrow_an_endpoint_or_use_a_later_duplicate() {
    for defect in [
        "half",
        "assoc",
        "owner",
        "crossed",
        "foreign",
        "deleted",
        "fractional",
    ] {
        let doc = open(&[&STANDARD.decode(BASE).unwrap()]);
        doc.write(|txn| {
            let mut mark = read_array_json(txn, CRITIC_MARKUP_MARKS_ARRAY).remove(1);
            let array = txn.get_array(CRITIC_MARKUP_MARKS_ARRAY).unwrap();
            array.push_back(txn, json_to_any(&mark));
            match defect {
                "half" => {
                    mark.as_object_mut().unwrap().remove("anchorEnd");
                }
                "assoc" => mark["anchorEnd"]["assoc"] = json!(0),
                "owner" => mark["anchorStart"]["type"]["clock"] = json!(1),
                "crossed" => mark["anchorStart"]["item"]["clock"] = json!(14),
                "fractional" => mark["anchorEnd"]["item"]["clock"] = json!(11.5),
                "foreign" => {
                    let other = txn.get_or_insert_xml_fragment("other");
                    let text = other.push_back(txn, XmlTextPrelim::new("Alpha"));
                    let yrs::branch::BranchID::Nested(owner) =
                        yrs::branch::Branch::id(text.as_ref())
                    else {
                        unreachable!()
                    };
                    for (name, index) in [("anchorStart", 0), ("anchorEnd", 4)] {
                        let sticky = text.sticky_index(txn, index, Assoc::After).unwrap();
                        let item = sticky.id().unwrap();
                        mark[name]["type"] =
                            json!({"client":owner.client.get(),"clock":owner.clock});
                        mark[name]["item"] = json!({"client":item.client.get(),"clock":item.clock});
                    }
                }
                "deleted" => {
                    let text = body_text(txn);
                    text.remove_range(txn, 5, 5);
                    text.insert(txn, 5, "Alpha");
                }
                _ => unreachable!(),
            }
            txn.get_or_insert_map("criticMarkupUndoAnchors").insert(
                txn,
                "11:20",
                json_to_any(&mark),
            );
        })
        .unwrap();
        assert!(
            project(&doc, &SerializeOptions::default()).is_none(),
            "{defect}"
        );
        assert!(
            extract_comments(&doc).unwrap().iter().all(|m| m.id != "s"),
            "{defect}"
        );
    }
}

fn body_text(txn: &impl ReadTxn) -> yrs::XmlTextRef {
    txn.get_xml_fragment(BODY_FRAGMENT)
        .unwrap()
        .successors(txn)
        .find_map(|node| match node {
            XmlOut::Text(text) => Some(text),
            _ => None,
        })
        .unwrap()
}

#[test]
fn external_edits_at_both_edges_stay_outside_the_inline_suggestion() {
    let doc = open(&[&STANDARD.decode(BASE).unwrap()]);
    doc.write(|txn| {
        let text = body_text(txn);
        text.insert(txn, 10, "R");
        text.insert(txn, 5, "L");
    })
    .unwrap();
    let comments = extract_comments(&doc).unwrap();
    let suggestion = comments.iter().find(|m| m.id == "s").unwrap();
    assert_eq!(
        (
            suggestion.start,
            suggestion.end,
            suggestion.visible_text.as_str()
        ),
        (4, 9, "Alpha")
    );
    // Missing comment history leaves a stale comment on a competing copy.
    assert!(
        project(
            &doc,
            &SerializeOptions {
                read_file_body: Some(&|| Ok(Some("𐐀 {~~Old~>Alpha~~} Alpha.".into()))),
                ..Default::default()
            }
        )
        .is_none()
    );
    let body = project(
        &doc,
        &SerializeOptions {
            read_file_body: Some(&|| {
                Ok(Some(
                    "𐐀 {~~Old~>Alpha~~} {==Alpha==}{>>id=c;type=comment | Check<<}.".into(),
                ))
            }),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(body.contains("L{~~Old~>Alpha~~}R"), "{body}");
}

#[test]
fn replacement_cannot_detach_an_anchored_duplicate_hidden_by_a_legacy_winner() {
    let doc = open(&[&STANDARD.decode(BASE).unwrap()]);
    doc.write(|txn| {
        let array = txn.get_array(CRITIC_MARKUP_MARKS_ARRAY).unwrap();
        array.insert(
            txn,
            0,
            json_to_any(&json!({
                "id":"s", "kind":"substitution", "visibleText":"Alpha",
                "originalText":"Legacy", "start":3, "end":8
            })),
        );
    })
    .unwrap();
    // Decoding rebuilds unordered Any maps. Compare bytes across the attempted
    // replacement on each instance, not across independent map encodings.
    let refuse = |doc: &Document| {
        assert!(
            project(doc, &SerializeOptions::default())
                .unwrap()
                .contains("{~~Legacy~>Alpha~~}")
        );
        let before = doc.encode_state().unwrap();
        let outcome = Converter::new(CalloutTypes::new([])).replace_body(
            doc,
            "Different.",
            ReplaceOptions {
                critic_marks: CriticMarks::Kept,
                ..Default::default()
            },
        );
        assert_eq!(outcome, ReplaceOutcome::Failed);
        let after = doc.encode_state().unwrap();
        assert_eq!(after, before);
        after
    };
    let reopened = open(&[&refuse(&doc)]);
    assert_eq!(
        reopened.state_vector().unwrap(),
        doc.state_vector().unwrap()
    );
    refuse(&reopened);
    reopened
        .write(|txn| {
            txn.get_array(CRITIC_MARKUP_MARKS_ARRAY)
                .unwrap()
                .remove(txn, 0);
        })
        .unwrap();
    assert!(
        project(&reopened, &SerializeOptions::default())
            .unwrap()
            .contains("{~~Old~>Alpha~~}")
    );
}

#[test]
fn replacing_an_editor_owned_fragment_refuses_before_detaching_live_anchors() {
    let doc = open(&[&STANDARD.decode(BASE).unwrap()]);
    let before = doc.encode_state().unwrap();
    let outcome = Converter::new(CalloutTypes::new([])).replace_body(
        &doc,
        "Different.",
        ReplaceOptions {
            critic_marks: CriticMarks::Kept,
            ..Default::default()
        },
    );
    assert_eq!(outcome, ReplaceOutcome::Failed);
    assert_eq!(doc.encode_state().unwrap(), before);
}
