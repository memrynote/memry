//! OneNote page parsing (Step 32, #3549): the mappers of `packages/importers/src/onenote/` and
//! the DOM pass of `apps/desktop/src/main/import/onenote/page-dom.ts`. They read what Microsoft
//! Graph answers: [`multipart`] splits a page into HTML and InkML, [`page_html`] and
//! [`page_dom`] turn the HTML into Markdown around the attachment downloads, [`inkml`] draws the
//! ink and [`mathml`] turns formulas into LaTeX, both over the fast-xml-parser port in `xml`, and
//! [`map_tree`] places every page in the vault. [`auth`] signs in to Microsoft and [`graph`]
//! reads the account; [`importer`] imports it, keeping the pages done in [`state`].

pub mod auth;
mod css;
pub mod error;
pub mod graph;
pub mod importer;
pub mod inkml;
pub mod map_tree;
pub mod mathml;
pub mod multipart;
pub mod page_dom;
pub mod page_html;
pub mod state;
mod xml;
