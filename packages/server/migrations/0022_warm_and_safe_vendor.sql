-- Adds the Warm & Safe vendor (Darren, 2026-12-04) the same way 0009 added Acme/TechNiche,
-- so it reaches every environment with a normal push instead of the Manage Vendors form.
--
-- Their daily file (e.g. wns-inventory-2026-12-04.csv) is a plain CSV with three columns:
-- SKU, Product Name, Stock Status. There is no UPC and no quantity: Stock Status is the word
-- "In Stock" or "Out of Stock", which the simple_csv parser turns into the in-stock threshold
-- or 0 (columnMapping.stockTextValues). SKUs match Miva's MPN; Miva brand is "Warm & Safe".
-- Every setting stays editable afterwards in Manage Vendors.
--
-- ON CONFLICT DO NOTHING so a vendor already created by hand through the UI is left alone.
INSERT INTO vendor_configs (vendor_key, vendor_label, in_stock_threshold, timezone, brand_allowlist, match_strategy, missing_blocker_code, file_shape, column_mapping)
VALUES
  ('wns', 'Warm & Safe', 6, 'America/New_York', ARRAY['Warm & Safe'], 'sku-to-mpn', NULL, 'simple_csv',
   '{"identifierColumn":"SKU","identifierType":"sku","descriptionColumn":"Product Name","quantityColumn":"Stock Status","stockTextValues":{"inStock":["In Stock"],"outOfStock":["Out of Stock"]}}'::jsonb)
ON CONFLICT (vendor_key) DO NOTHING;
