-- data.db, migration 0052: indexes that keep the task commands' cost at the
-- size of what they read or write, not the size of the vault (#3517,
-- PERF-TASKS-FIX). Measured over 5,000 tasks: the outbox holds a row per
-- unpushed record, and every enqueue scanned all of it twice (the `create`
-- probe and the superseded-row delete in `sync::outbox::insert`); every
-- activity row's retention prune scanned every activity row; a task list page
-- sorted every live task; subtask counts, a new task's position and each
-- write's source-note read scanned every task.
--
-- Indexes only: no table, row or query result changes, and the order of rows
-- with one (item_type, item_id) stays the rowid order the outbox queries read.
-- An older build ignores them and SQLite keeps them current on its writes.
-- Device-local, never synced.

-- `outbox::insert`, `delete_wins`, `requeue`, the tombstone apply and every
-- other per-item outbox lookup.
CREATE INDEX IF NOT EXISTS outbox_item ON outbox (item_type, item_id);

-- The retention prune each activity row runs (`domain::task_activity::prune_in`).
CREATE INDEX IF NOT EXISTS task_activity_created ON task_activity (created_at);

-- `tasks:list` in its default `position` order (`domain::tasks::list::page`).
CREATE INDEX IF NOT EXISTS tasks_position ON tasks (position, id);

-- Subtasks by position, and the subtask counts of a page
-- (`domain::tasks::model::subtask_ids`, `domain::tasks::list::items`).
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent_id, position, id);

-- A new task's position (`domain::tasks::model::next_position`).
CREATE INDEX IF NOT EXISTS tasks_project_parent ON tasks (project_id, parent_id, position);

-- The source notes read before every task write (`api::tasks_write::source_notes`).
CREATE INDEX IF NOT EXISTS tasks_source_note ON tasks (source_note_id)
  WHERE source_note_id IS NOT NULL;
