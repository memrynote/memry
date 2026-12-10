//! OneNote page parsing (Step 32, #3549): the mappers of `packages/importers/src/onenote/` that
//! read what Microsoft Graph answers. [`multipart`] splits a page into HTML and InkML,
//! [`page_html`] runs the string passes over the HTML before it is parsed, [`inkml`] draws the
//! ink and [`mathml`] turns formulas into LaTeX, both over the fast-xml-parser port in `xml`, and
//! [`map_tree`] places every page in the vault. Sign-in, Graph and the importer build on these.

pub mod inkml;
pub mod map_tree;
pub mod mathml;
pub mod multipart;
pub mod page_html;
mod xml;
