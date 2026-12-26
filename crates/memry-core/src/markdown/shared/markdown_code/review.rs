use super::{LegacyReading, REVIEW, Visitor, walk_markdown};

/// Hide code and ordinary Markdown comments from the review scanner without
/// changing byte offsets. A review payload is opaque, even when it quotes code.
pub fn review_mask(markdown: &str) -> String {
    struct Review;
    impl Visitor for Review {
        fn reviews(&self) -> bool {
            true
        }

        fn code_line(&mut self, line: &str) -> String {
            " ".repeat(line.len())
        }

        fn code_span(&mut self, source: &str) -> String {
            " ".repeat(source.len())
        }

        fn text_open(&mut self, open: &str) -> String {
            open.to_owned()
        }

        fn comment(&mut self, source: &str, _: bool, _: bool, _: bool) -> String {
            if source.starts_with(REVIEW.open) {
                source.to_owned()
            } else {
                " ".repeat(source.len())
            }
        }
    }
    walk_markdown(markdown, LegacyReading::default(), &mut Review)
}
