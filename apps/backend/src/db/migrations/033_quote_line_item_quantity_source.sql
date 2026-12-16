-- Quantity provenance on the quote line snapshot.
-- heard: the memo stated the count, length, or duration.
-- typed: the contractor edited the quantity on the draft.
-- defaulted: the line was stored with a filled-in quantity (usually 1).
-- NULL on rows written before this column. Do not infer heard.

ALTER TABLE quote_line_items
  ADD COLUMN IF NOT EXISTS quantity_source VARCHAR(20);

ALTER TABLE quote_line_items
  DROP CONSTRAINT IF EXISTS quote_line_items_quantity_source_allowed;

ALTER TABLE quote_line_items
  ADD CONSTRAINT quote_line_items_quantity_source_allowed
  CHECK (
    quantity_source IS NULL OR quantity_source IN (
      'heard',
      'typed',
      'defaulted'
    )
  );

COMMENT ON COLUMN quote_line_items.quantity_source IS
  'Snapshot quantity provenance: heard | typed | defaulted. NULL on older rows means unknown — do not infer heard. Not a price. Never invent a quantity.';
