//! Background services of the app that run outside the vault session's own work.

pub mod capture;
pub mod file_text;
pub mod image_processing;
pub mod inbox_items;
pub mod inbox_jobs;
pub mod ocr_languages;
pub mod voice;
pub use crate::web_fetch;
