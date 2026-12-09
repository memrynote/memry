//! OneNote page parsing (Step 32, #3549): the mappers of `packages/importers/src/onenote/` that
//! read what Microsoft Graph answers. [`inkml`] draws a page's ink and [`mathml`] turns its
//! formulas into LaTeX, both over the fast-xml-parser port in `xml`. Sign-in, Graph and the
//! importer build on these.

pub mod inkml;
pub mod mathml;
mod xml;
