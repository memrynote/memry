use super::*;
use crate::crdt::blocks::{TableContent, extract_blocks, extract_table};
use crate::crdt::body_edit::{BlockEdit, append_snapshot, apply, snapshot_block};
use crate::crdt::{BODY_FRAGMENT, Document, DocumentRegistry, canonical_fragment};
use crate::markdown::convert::{NoEmbeds, api::Converter, restore::SerializeOptions};
use serde_json::Value as Json;
use std::sync::Arc;
use yrs::{StateVector, WriteTxn, updates::decoder::Decode};

const ORIGINAL: &str = concat!(
    "<!-- table-colors:{\"2:0\":{\"backgroundColor\":\"yellow\"}} -->\n",
    "<!-- table-align:{\"2:0\":\"right\"} -->\n",
    "<!-- table-layout:{\"columnWidths\":[120,180]} -->\n",
    "| H1 | H2 |\n| --- | --- |\n| cat | a |\n| **dog** | b |\n| | |\n"
);

fn open(device: &str) -> Arc<Document> {
    DocumentRegistry::new(device, Arc::new(|_, _| {}))
        .get_or_open("table-note")
        .unwrap()
}

fn seed(converter: &Converter, document: &Document, body: &str) -> String {
    assert!(converter.seed_body(document, body, None, None, &NoEmbeds));
    extract_blocks(document)
        .unwrap()
        .into_iter()
        .find(|block| block.kind == "table")
        .unwrap()
        .id
        .unwrap()
}

fn layout(document: &Document, table: &str) -> TableContent {
    extract_table(document, table).unwrap().unwrap()
}

fn grid(table: &TableContent) -> Vec<Vec<String>> {
    table
        .rows
        .iter()
        .map(|row| {
            row.cells
                .iter()
                .map(|cell| {
                    cell.content
                        .iter()
                        .flat_map(|block| &block.inline)
                        .map(|run| run.text.as_str())
                        .collect()
                })
                .collect()
        })
        .collect()
}

fn first_table(txn: &impl ReadTxn) -> XmlElementRef {
    let fragment = txn.get_xml_fragment(BODY_FRAGMENT).unwrap();
    fragment
        .successors(txn)
        .find_map(|node| match node {
            XmlOut::Element(node) if node.tag().as_ref() == "table" => Some(node),
            _ => None,
        })
        .unwrap()
}

fn swap(document: &Document, rows: &[usize], columns: &[usize]) {
    document
        .write(|txn| {
            let table = first_table(txn);
            let backing = super::rows(&table, txn);
            let root = txn.get_or_insert_map(ROOT);
            if !rows.is_empty() {
                let groups = rows
                    .iter()
                    .map(|&i| Any::Array(vec![Any::String(id(&backing[i]).into())].into()))
                    .collect::<Vec<_>>();
                root.insert(
                    txn,
                    format!("{}/rows", id(&table)),
                    Any::Array(groups.into()),
                );
            }
            if !columns.is_empty() {
                let groups = columns
                    .iter()
                    .map(|&i| {
                        let witnesses = backing
                            .iter()
                            .map(|row| Any::String(format!("{}:0", id(&cells(row, txn)[i])).into()))
                            .collect::<Vec<_>>();
                        Any::Array(witnesses.into())
                    })
                    .collect::<Vec<_>>();
                root.insert(
                    txn,
                    format!("{}/columns", id(&table)),
                    Any::Array(groups.into()),
                );
            }
        })
        .unwrap();
}

fn table_block(converter: &Converter, document: &Document) -> Json {
    converter
        .blocks(document, BODY_FRAGMENT)
        .unwrap()
        .into_iter()
        .find_map(|mut block| (block["type"] == "table").then(|| block["content"].take()))
        .unwrap()
}

fn set_text(document: &Document, table: &str, row: u32, column: u32, text: &str) {
    apply(
        document,
        &BlockEdit::SetCellText {
            table_id: table.into(),
            row,
            column,
            text: text.into(),
        },
    )
    .unwrap();
}

#[test]
fn offline_native_edit_merges_into_logical_markdown_and_reopens_without_metadata() {
    let converter = Converter::new(Default::default()).with_logical_table_order();
    let a = open("tauri");
    let table = seed(&converter, &a, ORIGINAL);
    let b = open("ios");
    b.apply_durable_update(&a.encode_state().unwrap()).unwrap();
    let common = StateVector::decode_v1(&a.state_vector().unwrap()).unwrap();
    let physical = canonical_fragment(&a).unwrap();

    swap(&a, &[0, 2, 1, 3], &[1, 0]);
    assert_eq!(
        canonical_fragment(&a).unwrap(),
        physical,
        "a move must not write the backing fragment"
    );
    // The shipped native edit enters here, before seeing the new root: (1, 0)
    // is the physical cat. It is not an imitation of the writer's Y update.
    set_text(&b, &table, 1, 0, "ct");
    let update = b.read(|txn| txn.encode_diff_v1(&common)).unwrap();
    a.apply_durable_update(&update).unwrap();
    let body = converter
        .serialize_note_body(&a, BODY_FRAGMENT, &SerializeOptions::default())
        .unwrap();
    let lines = body
        .markdown
        .lines()
        .filter(|line| line.starts_with('|'))
        .collect::<Vec<_>>();
    assert!(
        lines[0].find("H2").unwrap() < lines[0].find("H1").unwrap(),
        "{}",
        body.markdown
    );
    assert!(
        lines[2].find(" b ").unwrap() < lines[2].find("**dog**").unwrap(),
        "{}",
        body.markdown
    );
    assert!(
        lines[3].find(" a ").unwrap() < lines[3].find("ct").unwrap(),
        "{}",
        body.markdown
    );
    assert!(!body.markdown.contains("cat"));
    assert!(
        body.markdown
            .contains("<!-- table-colors:{\"1:1\":{\"backgroundColor\":\"yellow\"}} -->"),
        "{}",
        body.markdown
    );
    assert!(
        body.markdown
            .contains("<!-- table-align:{\"1:1\":\"right\"} -->")
    );
    assert!(
        body.markdown
            .contains("<!-- table-layout:{\"columnWidths\":[180,120]} -->")
    );
    assert_eq!(body.markdown.matches("<!--").count(), 3);

    let file_only = open("file-recovery");
    let opened = seed(&converter, &file_only, &body.markdown);
    assert_eq!(
        grid(&layout(&file_only, &opened)),
        vec![
            vec!["H2", "H1"],
            vec!["b", "dog"],
            vec!["a", "ct"],
            vec!["", ""]
        ]
    );
    assert_eq!(
        layout(&file_only, &opened).column_widths,
        vec![Some(180.0), Some(120.0)]
    );
}

#[test]
fn a_projected_blank_header_survives_writeback_without_changing_an_ordinary_table() {
    const SEPARATOR: &str = "Ordinary table follows.";
    let converter = Converter::new(Default::default()).with_logical_table_order();
    let document = open("tauri");
    let source = format!("{ORIGINAL}\n{SEPARATOR}\n\n| U | V |\n| --- | --- |\n| x | y |");
    seed(&converter, &document, &source);
    let ordinary = extract_blocks(&document)
        .unwrap()
        .into_iter()
        .filter(|block| block.kind == "table")
        .nth(1)
        .unwrap()
        .id
        .unwrap();
    set_text(&document, &ordinary, 0, 0, "");
    set_text(&document, &ordinary, 0, 1, "");
    assert_eq!(layout(&document, &ordinary).header_rows, 1);
    let serialize = || {
        converter
            .serialize_note_body(&document, BODY_FRAGMENT, &SerializeOptions::default())
            .unwrap()
            .markdown
    };
    let baseline = serialize();
    swap(&document, &[3, 0, 1, 2], &[0, 1]);
    let markdown = serialize();
    assert_eq!(markdown.matches("<!--").count(), 3);
    let (projected, unchanged) = markdown.split_once(SEPARATOR).unwrap();
    assert_eq!(projected.matches("<strong></strong>").count(), 1);
    assert_eq!(unchanged, baseline.split_once(SEPARATOR).unwrap().1);
    assert!(!unchanged.contains("<strong></strong>"));
    let file_only = open("file-recovery");
    let opened = seed(&converter, &file_only, &markdown);
    let recovered = layout(&file_only, &opened);
    assert_eq!(recovered.header_rows, 1);
    assert_eq!(
        grid(&recovered),
        vec![
            vec!["", ""],
            vec!["H1", "H2"],
            vec!["cat", "a"],
            vec!["dog", "b"]
        ]
    );
    assert_eq!(
        recovered.rows[3].cells[0].background_color.as_deref(),
        Some("yellow")
    );
    assert_eq!(
        recovered.rows[3].cells[0].text_alignment.as_deref(),
        Some("right")
    );
    assert_eq!(recovered.column_widths, vec![Some(120.0), Some(180.0)]);
}

#[test]
fn independent_axes_converge_in_the_opted_in_converter_but_native_copy_stays_physical() {
    let converter = Converter::new(Default::default()).with_logical_table_order();
    let a = open("rows");
    let table = seed(&converter, &a, ORIGINAL);
    let b = open("columns");
    b.apply_durable_update(&a.encode_state().unwrap()).unwrap();
    swap(&a, &[0, 2, 1, 3], &[]);
    swap(&b, &[], &[1, 0]);
    a.apply_durable_update(&b.encode_state().unwrap()).unwrap();
    b.apply_durable_update(&a.encode_state().unwrap()).unwrap();
    let expected = converter
        .doc_to_canonical_markdown(&a, BODY_FRAGMENT)
        .unwrap();
    assert_eq!(
        converter
            .doc_to_canonical_markdown(&b, BODY_FRAGMENT)
            .unwrap(),
        expected
    );
    let projected = table_block(&converter, &a);
    assert_eq!(
        projected["rows"][1]["cells"][1]["content"][0]["text"],
        "dog"
    );
    let widths = projected["columnWidths"].as_array().unwrap();
    assert_eq!(
        widths.iter().map(Json::as_f64).collect::<Vec<_>>(),
        vec![Some(180.0), Some(120.0)]
    );

    let copy = open("native-copy");
    append_snapshot(&copy, &snapshot_block(&a, &table).unwrap()).unwrap();
    let copied = layout(&copy, &table);
    assert_eq!(
        grid(&copied),
        vec![
            vec!["H1", "H2"],
            vec!["cat", "a"],
            vec!["dog", "b"],
            vec!["", ""]
        ]
    );
    assert_eq!(copied.column_widths, vec![Some(120.0), Some(180.0)]);
    assert_eq!(
        copied.rows[2].cells[0].text_alignment.as_deref(),
        Some("right")
    );
    assert_eq!(
        copied.rows[2].cells[0].background_color.as_deref(),
        Some("yellow")
    );
    assert!(copy.read(|txn| txn.get_map(ROOT).is_none()).unwrap());
}

#[test]
fn a_normal_converter_and_native_cell_writer_ignore_received_order_but_keep_the_root() {
    let converter = Converter::new(Default::default());
    let receiver = open("receiver");
    let table = seed(&converter, &receiver, ORIGINAL);
    let peer = open("ordered-peer");
    peer.apply_durable_update(&receiver.encode_state().unwrap())
        .unwrap();
    let baseline = converter
        .serialize_note_body(&receiver, BODY_FRAGMENT, &SerializeOptions::default())
        .unwrap();
    swap(&peer, &[0, 2, 1, 3], &[1, 0]);
    receiver
        .apply_durable_update(&peer.encode_state().unwrap())
        .unwrap();
    assert_eq!(
        converter
            .serialize_note_body(&receiver, BODY_FRAGMENT, &SerializeOptions::default())
            .unwrap(),
        baseline
    );

    // A draft captured (1, 0) before the remote order arrived. The existing
    // native API still edits cat at that same physical coordinate.
    set_text(&receiver, &table, 1, 0, "ct");
    let restarted = open("receiver-restart");
    restarted
        .apply_durable_update(&receiver.encode_state().unwrap())
        .unwrap();
    let physical = layout(&restarted, &table);
    assert_eq!(
        grid(&physical),
        vec![
            vec!["H1", "H2"],
            vec!["ct", "a"],
            vec!["dog", "b"],
            vec!["", ""]
        ]
    );
    assert_eq!(
        table_block(&converter, &restarted)["rows"][1]["cells"][0]["content"][0]["text"],
        "ct"
    );
    let opted_in = converter.with_logical_table_order();
    let logical = table_block(&opted_in, &restarted);
    assert_eq!(logical["rows"][1]["cells"][1]["content"][0]["text"], "dog");
    assert_eq!(logical["rows"][2]["cells"][1]["content"][0]["text"], "ct");
}

#[test]
fn a_legacy_blank_header_and_an_unknown_order_record_keep_legacy_bytes() {
    let converter = Converter::new(Default::default()).with_logical_table_order();
    let doc = open("legacy");
    let table = seed(&converter, &doc, ORIGINAL);
    set_text(&doc, &table, 0, 0, "");
    set_text(&doc, &table, 0, 1, "");
    let before = converter
        .doc_to_canonical_markdown(&doc, BODY_FRAGMENT)
        .unwrap();
    assert!(!before.contains("<strong>"));
    assert!(doc.read(|txn| txn.get_map(ROOT).is_none()).unwrap());
    let unknown = doc
        .write(|txn| {
            let table = first_table(txn);
            let key = format!("{}/rows", id(&table));
            let root = txn.get_or_insert_map(ROOT);
            root.insert(txn, key.as_str(), "unrecognized format");
            key
        })
        .unwrap();
    assert_eq!(
        converter
            .doc_to_canonical_markdown(&doc, BODY_FRAGMENT)
            .unwrap(),
        before
    );
    apply(
        &doc,
        &BlockEdit::InsertRow {
            table_id: table,
            at: 1,
        },
    )
    .unwrap();
    let restarted = open("legacy-restart");
    restarted
        .apply_durable_update(&doc.encode_state().unwrap())
        .unwrap();
    restarted
        .read(|txn| {
            let root = txn.get_map(ROOT).unwrap();
            assert_eq!(root.len(txn), 1);
            assert_eq!(
                root.get(txn, &unknown).unwrap().to_string(txn),
                "unrecognized format"
            );
        })
        .unwrap();
}

#[test]
fn a_native_row_insert_uses_column_slots_and_the_opted_in_reader_handles_spans() {
    let converter = Converter::new(Default::default());
    let doc = open("native-merged-table");
    let block = seed(
        &converter,
        &doc,
        "| A | B | C |\n| --- | --- | --- |\n| x | y | z |",
    );
    doc.write(|txn| {
        let table = first_table(txn);
        let row = &rows(&table, txn)[0];
        let first = &cells(row, txn)[0];
        let last = &cells(row, txn)[2];
        first.insert_attribute(txn, "colspan", 2.0);
        row.remove_range(txn, 1, 1);
        let groups = [
            format!("{}:0", id(last)),
            format!("{}:0", id(first)),
            format!("{}:1", id(first)),
        ]
        .into_iter()
        .map(|witness| Any::Array(vec![Any::String(witness.into())].into()))
        .collect::<Vec<_>>();
        txn.get_or_insert_map(ROOT).insert(
            txn,
            format!("{}/columns", id(&table)),
            Any::Array(groups.into()),
        );
    })
    .unwrap();
    apply(
        &doc,
        &BlockEdit::InsertRow {
            table_id: block.clone(),
            at: 1,
        },
    )
    .unwrap();
    let physical = layout(&doc, &block);
    assert_eq!(
        grid(&physical),
        vec![vec!["A", "C"], vec!["", "", ""], vec!["x", "y", "z"]]
    );
    let logical = Converter::new(Default::default()).with_logical_table_order();
    let projected = table_block(&logical, &doc);
    assert_eq!(projected["rows"][0]["cells"][0]["content"][0]["text"], "C");
    assert_eq!(
        projected["rows"][0]["cells"][1]["props"]["colspan"].as_f64(),
        Some(2.0)
    );
    assert_eq!(projected["rows"][2]["cells"][0]["content"][0]["text"], "z");

    // A rowspan changes the geometry the old permutation was defined on. The
    // v1 reader shows physical order without removing any surviving cells.
    doc.write(|txn| {
        let table = first_table(txn);
        let rows = rows(&table, txn);
        cells(&rows[0], txn)[1].insert_attribute(txn, "rowspan", 2.0);
        rows[1].remove_range(txn, 2, 1);
    })
    .unwrap();
    assert_eq!(table_block(&logical, &doc), table_block(&converter, &doc));
}

#[test]
fn the_opted_in_reader_resolves_restored_row_aliases_and_explicit_headers() {
    let converter = Converter::new(Default::default());
    let doc = open("restored-row");
    seed(&converter, &doc, ORIGINAL);
    doc.write(|txn| {
        let table = first_table(txn);
        let table_key = id(&table);
        let rows = rows(&table, txn);
        let root = txn.get_or_insert_map(ROOT);
        // The renderer's undo author stores the resurrected item ID as an
        // alias of the original witness, without rewriting its axis entry.
        root.insert(txn, format!("{}/source", id(&rows[2])), "1:1");
        let groups: Vec<_> = [id(&rows[0]), "1:1".to_owned(), id(&rows[1]), id(&rows[3])]
            .into_iter()
            .map(|witness| Any::Array(vec![Any::String(witness.into())].into()))
            .collect();
        root.insert(txn, format!("{table_key}/rows"), Any::Array(groups.into()));
        root.insert(
            txn,
            format!("{table_key}/headers"),
            Any::Array(vec![Any::Number(0.0), Any::Number(1.0)].into()),
        );
    })
    .unwrap();
    let peer = open("restored-row-peer");
    peer.apply_durable_update(&doc.encode_state().unwrap())
        .unwrap();
    let table = table_block(&converter.with_logical_table_order(), &peer);
    assert_eq!(table["rows"][1]["cells"][0]["content"][0]["text"], "dog");
    assert_eq!(table["rows"][2]["cells"][0]["content"][0]["text"], "cat");
    assert_eq!(table["headerRows"], Json::Null);
    assert_eq!(table["headerCols"], 1);
}
