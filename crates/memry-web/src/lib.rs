//! Web capture services of the desktop app: the article extractor and the URI escapes. A leaf
//! crate: it never depends on memry-core or tauri. memry-desktop re-exports both modules, so
//! `memry_desktop::web::…` and `memry_desktop::uri::…` keep resolving.

pub mod uri;
pub mod web;
