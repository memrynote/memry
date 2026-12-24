//! `renderFigure`'s caption: a `figure` with an `img` and a non-empty `figcaption` goes to the
//! importer's `captionedImage` hook first.

use memry_core::markdown::frontmatter::js_trim;

use super::{Converter, HtmlMdError, tag};
use crate::web::extract::dom::NodeId;
use crate::web::extract::utils::text::collapse_whitespace;

impl Converter<'_> {
    /// The hook's markdown for `img` in `fig`, or `None` without a caption or a hook answer.
    pub(super) fn captioned(
        &mut self,
        fig: NodeId,
        img: NodeId,
    ) -> Result<Option<String>, HtmlMdError> {
        let doc = self.doc;
        let found = self.select(fig, |n| tag(doc, n).as_deref() == Some("figcaption"))?;
        let Some(&caption) = found.first() else {
            return Ok(None);
        };
        let caption = js_trim(&collapse_whitespace(&self.text_of(caption)?)).to_owned();
        if caption.is_empty() {
            return Ok(None);
        }
        let src = doc.get_attribute(img, "src").unwrap_or_default();
        let alt = doc.get_attribute(img, "alt").unwrap_or_default();
        Ok(self.hooks.captioned_image(&src, js_trim(&alt), &caption))
    }
}
