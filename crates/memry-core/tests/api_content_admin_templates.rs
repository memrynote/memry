//! iOS Settings › Templates through the `Tasks` API keeps Electron's name rules
//! (`vault/templates.ts` `assertNameFree`, `availableTemplateName`; `templates-api.ts`
//! `name: z.string().min(1).max(200)`).
//!
//! | Test                                                      | Rule                                 |
//! | --------------------------------------------------------- | ------------------------------------ |
//! | a create refuses a name another template has              | `createTemplate` `assertNameFree`    |
//! | a duplicate takes the next free name                      | `duplicateTemplate`                  |
//! | a rename refuses another template's name, not its own     | `updateTemplate`, only a real rename |
//! | every write refuses a name over 200 UTF-16 units          | `name.max(200)`                      |

#[allow(unused_imports)]
use crate::http_fakes;
use crate::support;

use std::sync::Arc;

use http_fakes::FakeSecureStore;
use memry_core::api::content_admin::TemplateDraft;
use memry_core::api::errors::StorageError;
use memry_core::api::tasks::Tasks;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};

struct Surface {
    _dir: tempfile::TempDir,
    _vault: Vault,
    tasks: Arc<Tasks>,
}

fn surface(label: &str) -> Surface {
    let dir = support::scratch_dir(label);
    let vault = Vault::open("vault-1".to_string(), dir.path().display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[5u8; 32]).expect("a keypair");
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let tasks = vault.tasks(store).expect("the task surface");
    Surface {
        _dir: dir,
        _vault: vault,
        tasks,
    }
}

fn names(tasks: &Tasks) -> Vec<String> {
    let mut names: Vec<String> = tasks
        .template_list()
        .expect("list")
        .into_iter()
        .filter(|t| !t.is_built_in)
        .map(|t| t.name)
        .collect();
    names.sort();
    names
}

fn draft(name: &str) -> TemplateDraft {
    TemplateDraft {
        name: name.to_string(),
        description: None,
        icon: None,
        tags: Vec::new(),
        content: String::new(),
    }
}

fn refused<T: std::fmt::Debug>(result: Result<T, StorageError>) {
    assert!(
        matches!(result, Err(StorageError::Invalid { .. })),
        "{result:?}"
    );
}

#[test]
fn a_create_refuses_a_name_another_template_has() {
    let s = surface("api-template-create");
    s.tasks.create_template("Mine".into()).expect("the first");
    refused(s.tasks.create_template("Mine".into()));
    refused(s.tasks.create_template("  mine ".into()));
    refused(s.tasks.create_template("Blank Note".into()));
    assert_eq!(names(&s.tasks), ["Mine"]);
}

#[test]
fn a_duplicate_takes_the_next_free_name() {
    let s = surface("api-template-duplicate");
    let mine = s.tasks.create_template("Mine".into()).expect("create");
    s.tasks
        .duplicate_template(mine.clone(), "Mine".into())
        .expect("the copy");
    s.tasks
        .duplicate_template(mine, "mine".into())
        .expect("the second copy");
    s.tasks
        .duplicate_template("blank".into(), "Blank Note".into())
        .expect("a built-in's copy");
    assert_eq!(
        names(&s.tasks),
        ["Blank Note 2", "Mine", "Mine 2", "mine 3"]
    );
}

#[test]
fn a_rename_refuses_another_templates_name_but_not_its_own() {
    let s = surface("api-template-rename");
    s.tasks.create_template("Mine".into()).expect("create");
    let other = s.tasks.create_template("Other".into()).expect("create");
    refused(s.tasks.update_template(other.clone(), draft("mine")));
    refused(
        s.tasks
            .update_template(other.clone(), draft("Weekly Review")),
    );
    s.tasks
        .update_template(other.clone(), draft("Other"))
        .expect("the same name saved back");
    s.tasks
        .update_template(other, draft("OTHER"))
        .expect("its own name in another case");
    assert_eq!(names(&s.tasks), ["Mine", "OTHER"]);
}

#[test]
fn every_write_refuses_a_name_over_200_utf16_units() {
    let s = surface("api-template-length");
    let long = "é".repeat(201);
    let full = "é".repeat(200);
    refused(s.tasks.create_template(long.clone()));
    refused(s.tasks.create_template(String::new()));
    let id = s.tasks.create_template(full.clone()).expect("200 units");
    refused(s.tasks.update_template(id.clone(), draft(&long)));
    refused(s.tasks.duplicate_template(id.clone(), long));
    refused(s.tasks.duplicate_template(id, String::new()));
    assert_eq!(names(&s.tasks), [full]);
}
