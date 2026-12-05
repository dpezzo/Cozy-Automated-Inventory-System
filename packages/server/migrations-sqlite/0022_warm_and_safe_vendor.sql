-- Adds the Warm & Safe vendor (Darren, 2026-12-04). See the Postgres migration of the same
-- name for the full notes. brand_allowlist and column_mapping are JSON text in SQLite.
-- INSERT OR IGNORE so a vendor already created by hand through the UI is left alone.
INSERT OR IGNORE INTO vendor_configs (vendor_key, vendor_label, in_stock_threshold, timezone, brand_allowlist, match_strategy, missing_blocker_code, file_shape, column_mapping)
VALUES
  ('wns', 'Warm & Safe', 6, 'America/New_York', '["Warm & Safe"]', 'sku-to-mpn', NULL, 'simple_csv',
   '{"identifierColumn":"SKU","identifierType":"sku","descriptionColumn":"Product Name","quantityColumn":"Stock Status","stockTextValues":{"inStock":["In Stock"],"outOfStock":["Out of Stock"]}}');
