-- index.db, migration 0017: FTS5 index and reference table for `pdf_highlight` (#1726, #8040).
--
-- Rebuildable derived index over `data.db`:
-- - `fts_pdf_highlights`: searches highlight quotes, comments, and source PDF titles.
-- - `pdf_highlight_refs`: tracks `memry://pdf-highlight/<id>` links and highlight cards
--   from notes (`source_kind = 'note'`) and canvases (`source_kind = 'canvas'`) for `used_in`.
CREATE VIRTUAL TABLE IF NOT EXISTS fts_pdf_highlights USING fts5 (
  id UNINDEXED,
  quote,
  comment,
  source_title,
  tokenize = 'porter unicode61'
);

CREATE TABLE IF NOT EXISTS pdf_highlight_refs (
  source_kind  TEXT NOT NULL,
  source_id    TEXT NOT NULL,
  highlight_id TEXT NOT NULL,
  PRIMARY KEY (source_kind, source_id, highlight_id)
);

CREATE INDEX IF NOT EXISTS idx_pdf_highlight_refs_highlight
  ON pdf_highlight_refs (highlight_id);
