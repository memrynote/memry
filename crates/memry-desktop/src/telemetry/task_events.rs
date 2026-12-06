//! The task and project lifecycle events of Electron's tasks publisher
//! (`tasks/publisher.ts:50-135`) and of the handlers that track their own
//! (`ipc/tasks-handlers.ts:101-108,261-275,392-402`): surface `tasks`, result `success`.

use super::events::TelemetryEvent;
use super::service::Service;
use crate::tasks::service::TaskEvent;

fn landed(name: &str, action: &str, object: &str) -> TelemetryEvent {
    let mut event = Service::event(name, "tasks", action);
    event.object_type = Some(object.to_owned());
    event.result = Some("success".to_owned());
    event
}

/// The publisher's event for one committed task event. `task_updated`, `project_updated` and
/// `project_archived` carry the changed fields, which [`TaskEvent`] does not, so they are not
/// tracked here; a move, a reorder and a tag change track nothing in Electron either.
pub fn for_task_event(event: &TaskEvent) -> Option<TelemetryEvent> {
    let (name, action, object) = match event {
        TaskEvent::Created(_) => ("task_created", "created", "task"),
        TaskEvent::Deleted(_) => ("task_deleted", "deleted", "task"),
        TaskEvent::Completed(_) => ("task_completed", "completed", "task"),
        TaskEvent::ProjectCreated(_) => ("project_created", "created", "project"),
        TaskEvent::ProjectDeleted(_) => ("project_deleted", "deleted", "project"),
        TaskEvent::Updated(_)
        | TaskEvent::Moved(_)
        | TaskEvent::TagsChanged
        | TaskEvent::ProjectUpdated(_)
        | TaskEvent::Reordered(_) => return None,
    };
    Some(landed(name, action, object))
}

/// `tasks:uncomplete`'s own event, for a reopen that landed.
pub fn task_reopened() -> TelemetryEvent {
    landed("task_reopened", "reopened", "task")
}

/// `tasks:project-link-item`'s own event. `item_type` is the link kind the write accepted
/// (`note`, `file` or `calendar_event`), never a name.
pub fn project_item_linked(item_type: &str) -> TelemetryEvent {
    landed("project_item_linked", "link_item", item_type)
}

/// `tasks:project-set-home-note`'s own `project_updated`.
pub fn project_home_note_set() -> TelemetryEvent {
    landed("project_updated", "set_home_note", "project")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shape(event: &TelemetryEvent) -> (&str, &str, &str, Option<&str>, Option<&str>) {
        (
            event.name.as_str(),
            event.surface.as_str(),
            event.action.as_str(),
            event.object_type.as_deref(),
            event.result.as_deref(),
        )
    }

    #[test]
    fn each_lifecycle_event_has_electrons_name_action_and_object() {
        let id = || "t1".to_owned();
        let cases = [
            (TaskEvent::Created(id()), "task_created", "created", "task"),
            (TaskEvent::Deleted(id()), "task_deleted", "deleted", "task"),
            (
                TaskEvent::Completed(id()),
                "task_completed",
                "completed",
                "task",
            ),
            (
                TaskEvent::ProjectCreated(id()),
                "project_created",
                "created",
                "project",
            ),
            (
                TaskEvent::ProjectDeleted(id()),
                "project_deleted",
                "deleted",
                "project",
            ),
        ];
        for (task_event, name, action, object) in cases {
            let event = for_task_event(&task_event).expect("tracked");
            assert_eq!(
                shape(&event),
                (name, "tasks", action, Some(object), Some("success"))
            );
            assert!(event.is_known(), "{name} is in the allowlist");
        }
        for quiet in [
            TaskEvent::Updated(id()),
            TaskEvent::Moved(id()),
            TaskEvent::TagsChanged,
            TaskEvent::ProjectUpdated(id()),
            TaskEvent::Reordered(vec![id()]),
        ] {
            assert_eq!(for_task_event(&quiet), None, "{quiet:?}");
        }
    }

    #[test]
    fn the_handler_events_have_electrons_shape() {
        let cases = [
            (task_reopened(), ("task_reopened", "reopened", "task")),
            (
                project_item_linked("calendar_event"),
                ("project_item_linked", "link_item", "calendar_event"),
            ),
            (
                project_home_note_set(),
                ("project_updated", "set_home_note", "project"),
            ),
        ];
        for (event, (name, action, object)) in cases {
            assert_eq!(
                shape(&event),
                (name, "tasks", action, Some(object), Some("success"))
            );
            assert!(event.is_known(), "{name} is in the allowlist");
        }
    }
}
