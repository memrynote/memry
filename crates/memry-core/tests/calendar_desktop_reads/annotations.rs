use memry_core::domain::calendar_items::event_series::ZoneBook;
use memry_core::domain::calendar_items::facets;
use memry_core::domain::calendar_items::projection;
use memry_core::domain::calendar_items::series_write::{SeriesScope, edit_occurrence};
use memry_core::domain::calendar_items::write::{self, EventPatch, NewEvent};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::domain::projects::{self, LinkItemType};
use memry_core::storage::open_data;
use memry_core::sync::apply::{apply_inbound, apply_pulled_delete};
use memry_core::sync::clock::clock_of;
use memry_core::sync::delete_keep::VaultFiles;
use serde_json::{Value, json};

use super::{NOW, event, inbound, range_input, scratch, seed_mirror};

#[test]
fn a_remote_tag_only_edit_does_not_roll_back_a_concurrent_provider_refresh() {
    let db = open_data(&scratch().join("data.db")).expect("open data.db");
    db.call_blocking(|conn| {
        seed_mirror(conn);
        let refresh = json!({"title":"Updated","clock":{"desktop":3}});
        let tagged = json!({"title":"Standup with Google","tags":["family"],
            "clock":{"desktop":2,"phone":1},"fieldClocks":{"tags":{"phone":1}}});
        for payload in [refresh, tagged] {
            apply_inbound(
                conn,
                &inbound("calendar_external_event", "ext-1", &payload),
                NOW + 1,
            )?;
        }
        let mut range = range_input(true);
        range.start_at = "2026-09-26T00:00:00.000Z".into();
        let items = projection::range(conn, &FixedZone(0), &range)?;
        assert_eq!(items[0].title, "Updated");
        assert_eq!(items[0].tags, ["family"]);
        Ok(())
    })
    .expect("merge tag and refresh");
}

#[test]
fn independently_pulled_mirrors_keep_the_latest_provider_revision_and_tags() {
    let db = open_data(&scratch().join("data.db")).expect("open data.db");
    db.call_blocking(|conn| {
        seed_mirror(conn);
        for payload in [
            json!({"title":"Latest","clock":{"desktop":3},"remoteUpdatedAt":"2026-09-25T12:00:00Z"}),
            json!({"title":"Old","clock":{"phone":2},"remoteUpdatedAt":"2026-09-23T10:00:00Z",
                "modifiedAt":"2026-09-26T10:00:00Z","tags":["family"],"fieldClocks":{"tags":{"phone":1}}}),
        ] {
            apply_inbound(conn,&inbound("calendar_external_event","ext-1",&payload),NOW)?;
        }
        let mirror = write::live_payload(conn,"calendar_external_event","ext-1")?.expect("mirror");
        assert_eq!(mirror["title"], "Latest");
        assert_eq!(mirror["tags"],json!(["family"]));
        Ok(())
    }).expect("merge independent pulls");
}

#[test]
fn a_recreated_mirror_keeps_annotations_omitted_by_an_older_peer() {
    for offline in [true, false] {
        let db = open_data(&scratch().join("data.db")).expect("open data.db");
        db.call_blocking(move |conn| {
            seed_mirror(conn);
            let kind = "calendar_external_event";
            let mut remote = write::live_payload(conn, kind, "ext-1")?.expect("mirror");
            facets::set_tags(conn, "ext-1", true, vec!["family".into()], "phone", NOW)?;
            apply_pulled_delete(
                conn,
                kind,
                "ext-1",
                NOW + 1,
                &clock_of([("desktop", 3)]),
                NOW + 1,
                "phone",
                VaultFiles {
                    root: scratch(),
                    own_writes: None,
                },
            )?;
            let queued = || {
                conn.query_row(
                    "SELECT count(*) FROM outbox WHERE item_id='ext-1'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
            };
            assert_eq!(queued(), 0);
            remote.insert(
                "clock".into(),
                if offline {
                    json!({"desktop":4})
                } else {
                    json!({"desktop":4,"phone":1})
                },
            );
            remote.insert("title".into(), json!("Recreated"));
            apply_inbound(
                conn,
                &inbound(kind, "ext-1", &Value::Object(remote)),
                NOW + 2,
            )?;
            let mirror = write::live_payload(conn, kind, "ext-1")?.expect("revived");
            assert_eq!(mirror["title"], "Recreated");
            assert_eq!(mirror.get("tags"), Some(&json!(["family"])));
            assert_eq!(mirror["fieldClocks"]["tags"], json!({"phone":1}));
            if offline {
                assert_eq!(queued(), 1);
            }
            Ok(())
        })
        .expect("restore private tags");
    }
}

#[test]
fn following_tags_keep_later_edits_and_inherit_the_series_project() {
    let db = open_data(&scratch().join("data.db")).expect("open data.db");
    db.call_blocking(|conn| {
        let mut input = range_input(true);
        input.event_zones = Some(Default::default());
        let book = ZoneBook {
            named: input.event_zones.as_ref().unwrap(),
            device: &FixedZone(0),
            device_name: "UTC",
        };
        let id = write::create_event(
            conn,
            &NewEvent {
                title: "Standup".into(),
                start_at: "2026-09-28T10:00:00.000Z".into(),
                timezone: "UTC".into(),
                recurrence_rule: Some(json!({"rrule":"FREQ=DAILY;COUNT=3"})),
                ..Default::default()
            },
            "desk",
            NOW,
        )?;
        let child = edit_occurrence(
            conn,
            &book,
            &id,
            "2026-09-30T10:00:00.000Z",
            SeriesScope::This,
            &EventPatch {
                title: Some("Planning".into()),
                ..Default::default()
            },
            "desk",
            NOW + 1,
        )?;
        projects::ensure_inbox(conn, NOW + 2)?;
        let project = projects::INBOX_ID.to_owned();
        projects::link(
            conn,
            &project,
            LinkItemType::CalendarEvent,
            &id,
            "desk",
            NOW + 3,
        )?
        .expect("link")
        .acknowledge();
        let before = projection::range(conn, &FixedZone(0), &input)?;
        let previous_projects = before[2].project_ids.clone();
        edit_occurrence(
            conn,
            &book,
            &id,
            "2026-09-29T10:00:00.000Z",
            SeriesScope::Following,
            &EventPatch {
                occurrence_tags: Some(vec!["team".into()]),
                ..Default::default()
            },
            "desk",
            NOW + 4,
        )?;
        let after = projection::range(conn, &FixedZone(0), &input)?;
        assert_eq!(after.len(), 3);
        assert_eq!(after[2].source_id, child);
        assert_eq!(after[2].title, "Planning");
        assert_eq!(previous_projects, std::slice::from_ref(&project));
        assert!(after[0].tags.is_empty());
        for item in &after[1..] {
            assert_eq!(item.tags, ["team"]);
            assert_eq!(item.project_ids, std::slice::from_ref(&project));
        }
        Ok(())
    })
    .expect("change tags without discarding overrides");
}

#[test]
fn private_tags_survive_mirror_refresh_and_never_queue_provider_writes() {
    let db = open_data(&scratch().join("data.db")).expect("open data.db");
    db.call_blocking(|conn| {
        seed_mirror(conn);
        let id = event(conn, "Dinner", "2026-09-26T05:00:00.000Z");
        conn.execute("DELETE FROM calendar_push_queue", []).unwrap();
        conn.execute("DELETE FROM outbox", []).unwrap();
        for (key, external) in [
            (id.as_str(), false),
            ("ext-1", true),
            ("eventkit:private:1", true),
        ] {
            facets::set_tags(
                conn,
                key,
                external,
                vec!["#Family".into(), "family".into(), "lea".into()],
                "desk",
                NOW,
            )?;
        }
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM calendar_push_queue", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        let refresh = json!({"title":"Updated","clock":{"desktop":3}});
        apply_inbound(
            conn,
            &inbound("calendar_external_event", "ext-1", &refresh),
            NOW + 1,
        )?;
        let mut range = range_input(true);
        range.start_at = "2026-09-26T00:00:00.000Z".into();
        let items = projection::range(conn, &FixedZone(0), &range)?;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Updated");
        for item in items {
            assert_eq!(item.tags, ["Family", "lea"]);
        }
        facets::set_tags(conn, &id, false, vec![], "desk", NOW + 2)?;
        assert!(
            projection::range(conn, &FixedZone(0), &range)?[1]
                .tags
                .is_empty()
        );
        Ok(())
    })
    .expect("annotate");
}
