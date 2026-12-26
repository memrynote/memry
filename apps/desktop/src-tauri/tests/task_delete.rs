//! `tasks_delete` through the IPC a renderer calls: without `subtasks` it takes the whole
//! subtree, as Electron's `deleteTask` and every caller other than the delete dialog's "Keep
//! subtasks" (the Agent's `tasks.delete` included) send it; with `"promote"` the direct subtasks
//! move up and only the task goes, in one write (#6763).

use serde_json::{Value, json};

use crate::task_search::{Fixture, landed, opened};

fn create(f: &Fixture, project: &str, title: &str, parent: Option<&str>) -> String {
    let answer = landed(
        f,
        "tasks_create",
        json!({ "input": { "projectId": project, "title": title, "parentId": parent } }),
    );
    answer["task"]["id"].as_str().unwrap().to_owned()
}

fn get(f: &Fixture, id: &str) -> Value {
    f.mocked.invoke("tasks_get", json!({ "id": id })).unwrap()
}

#[test]
fn tasks_delete_takes_the_subtree_by_default_and_promotes_the_subtasks_when_asked() {
    let f = opened();
    let project = landed(
        &f,
        "tasks_project_create",
        json!({ "input": { "name": "Garden" } }),
    );
    let project = project["project"]["id"].as_str().unwrap().to_owned();

    let kept = create(&f, &project, "Keep me", None);
    let kept_child = create(&f, &project, "Kept child", Some(&kept));
    landed(
        &f,
        "tasks_delete",
        json!({ "id": kept, "subtasks": "promote" }),
    );
    assert_eq!(get(&f, &kept), Value::Null);
    let child = get(&f, &kept_child);
    assert_eq!(child["title"], "Kept child", "the kept subtask survives");
    assert_eq!(child["parentId"], Value::Null, "moved to top level");

    let gone = create(&f, &project, "Take me", None);
    let gone_child = create(&f, &project, "Taken child", Some(&gone));
    landed(&f, "tasks_delete", json!({ "id": gone }));
    assert_eq!(get(&f, &gone), Value::Null);
    assert_eq!(get(&f, &gone_child), Value::Null);
}
