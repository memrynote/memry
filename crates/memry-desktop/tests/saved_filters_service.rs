//! The saved-filter commands of `TasksService` over a real vault: Electron's envelopes, the
//! `saved-filters-api.ts` bounds, the config merge that keeps unsent keys, and the `null`
//! expression clear.

use memry_core::api::errors::StorageError;
use memry_desktop::tasks::saved_filters::{
    SAVED_FILTER_NOT_FOUND, SavedFilterCreateInput, SavedFilterReorderInput, SavedFilterResult,
    SavedFilterUpdateInput, SavedFilterView,
};
use serde_json::{Value, json};

use crate::tasks_service::Fixture;

fn create(fixture: &Fixture, name: &str, config: Value) -> SavedFilterView {
    let mutation = fixture
        .service
        .create_saved_filter(SavedFilterCreateInput {
            name: name.to_owned(),
            config,
            expression: None,
        })
        .unwrap();
    assert!(mutation.success);
    mutation.saved_filter.unwrap()
}

fn update(json: Value) -> SavedFilterUpdateInput {
    serde_json::from_value(json).unwrap()
}

fn filters() -> Value {
    json!({ "filters": { "search": "a", "tags": ["x"], "folderPaths": ["f"] } })
}

#[test]
fn create_appends_and_list_answers_electrons_shape() {
    let fixture = Fixture::new();
    let first = create(&fixture, "One", filters());
    let second = create(&fixture, "Two", filters());

    assert_eq!((first.position, second.position), (0, 1));
    assert_eq!(first.config, filters());
    assert_eq!(first.expression, None);
    assert!(first.created_at.ends_with('Z'), "{}", first.created_at);
    assert_eq!(first.created_at.len(), "2026-01-01T00:00:00.000Z".len());
    let listed = fixture.service.saved_filters().unwrap().saved_filters;
    assert_eq!(listed, vec![first, second]);
    let wire = serde_json::to_value(&listed[0]).unwrap();
    assert!(wire.get("createdAt").is_some() && wire.get("expression") == Some(&Value::Null));
}

#[test]
fn create_refuses_what_the_zod_schema_refuses() {
    let fixture = Fixture::new();
    let bad = |name: &str, config: Value| {
        fixture.service.create_saved_filter(SavedFilterCreateInput {
            name: name.to_owned(),
            config,
            expression: None,
        })
    };
    assert!(matches!(
        bad("", filters()),
        Err(StorageError::Invalid { .. })
    ));
    assert!(matches!(
        bad(&"n".repeat(101), filters()),
        Err(StorageError::Invalid { .. })
    ));
    assert!(matches!(
        bad("No filters", json!({ "sort": {} })),
        Err(StorageError::Invalid { .. })
    ));
    assert!(
        fixture
            .service
            .saved_filters()
            .unwrap()
            .saved_filters
            .is_empty()
    );
}

#[test]
fn update_renames_merges_config_and_stars_in_one_answer() {
    let fixture = Fixture::new();
    let filter = create(&fixture, "One", filters());

    let mutation = fixture
        .service
        .update_saved_filter(update(json!({
            "id": filter.id,
            "name": "Renamed",
            "config": { "filters": { "search": "b", "folderPaths": [] } },
            "starred": true,
        })))
        .unwrap();

    assert!(mutation.success && mutation.error.is_none());
    let updated = mutation.saved_filter.unwrap();
    assert_eq!(updated.name, "Renamed");
    assert_eq!(
        updated.config,
        json!({
            "filters": { "search": "b", "tags": ["x"], "folderPaths": [] },
            "starred": true,
        })
    );
    assert_eq!(updated.created_at, filter.created_at);
    assert_eq!(
        fixture.service.saved_filters().unwrap().saved_filters,
        vec![updated]
    );
}

#[test]
fn update_sets_and_clears_the_expression_and_sets_the_position() {
    let fixture = Fixture::new();
    let filter = create(&fixture, "One", filters());
    let rules = json!({ "match": "all", "rules": [] });

    let set = fixture
        .service
        .update_saved_filter(update(
            json!({ "id": filter.id, "expression": rules, "position": 4 }),
        ))
        .unwrap()
        .saved_filter
        .unwrap();
    assert_eq!((set.expression, set.position), (Some(rules.clone()), 4));

    let untouched = fixture
        .service
        .update_saved_filter(update(json!({ "id": filter.id, "name": "Two" })))
        .unwrap()
        .saved_filter
        .unwrap();
    assert_eq!(untouched.expression, Some(rules));

    let cleared = fixture
        .service
        .update_saved_filter(update(json!({ "id": filter.id, "expression": null })))
        .unwrap()
        .saved_filter
        .unwrap();
    assert_eq!(cleared.expression, None);
    assert_eq!(cleared.config, filters());
}

#[test]
fn update_refuses_a_negative_position_and_writes_nothing() {
    let fixture = Fixture::new();
    let filter = create(&fixture, "One", filters());
    let answer = fixture.service.update_saved_filter(update(
        json!({ "id": filter.id, "name": "X", "position": -1 }),
    ));
    assert!(matches!(answer, Err(StorageError::Invalid { .. })));
    assert_eq!(
        fixture.service.saved_filters().unwrap().saved_filters,
        vec![filter]
    );
}

#[test]
fn a_missing_filter_is_the_not_found_envelope() {
    let fixture = Fixture::new();
    let mutation = fixture
        .service
        .update_saved_filter(update(json!({ "id": "gone", "name": "X" })))
        .unwrap();
    assert!(!mutation.success && mutation.saved_filter.is_none());
    assert_eq!(mutation.error.as_deref(), Some(SAVED_FILTER_NOT_FOUND));

    assert_eq!(
        fixture.service.delete_saved_filter("gone").unwrap(),
        SavedFilterResult {
            success: false,
            error: Some(SAVED_FILTER_NOT_FOUND.to_owned()),
        }
    );
}

#[test]
fn delete_and_reorder() {
    let fixture = Fixture::new();
    let one = create(&fixture, "One", filters());
    let two = create(&fixture, "Two", filters());
    let three = create(&fixture, "Three", filters());

    let reordered = fixture
        .service
        .reorder_saved_filters(SavedFilterReorderInput {
            ids: vec![three.id.clone(), one.id.clone(), "gone".to_owned()],
            positions: vec![0, 1, 2],
        })
        .unwrap();
    assert!(reordered.success);
    assert!(
        fixture
            .service
            .delete_saved_filter(&two.id)
            .unwrap()
            .success
    );

    let names: Vec<_> = fixture
        .service
        .saved_filters()
        .unwrap()
        .saved_filters
        .into_iter()
        .map(|filter| filter.name)
        .collect();
    assert_eq!(names, ["Three", "One"]);
    assert!(matches!(
        fixture
            .service
            .reorder_saved_filters(SavedFilterReorderInput {
                ids: vec![one.id],
                positions: vec![],
            }),
        Err(StorageError::Invalid { .. })
    ));
}

#[test]
fn an_update_whose_last_part_fails_writes_none_of_it() {
    let fixture = Fixture::new();
    let filter = create(&fixture, "One", filters());
    let answer = fixture.service.update_saved_filter(update(json!({
        "id": filter.id,
        "name": "Renamed",
        "starred": true,
        "expression": "not an object",
    })));
    assert!(matches!(answer, Err(StorageError::Invalid { .. })));
    assert_eq!(
        fixture.service.saved_filters().unwrap().saved_filters,
        vec![filter]
    );
}
