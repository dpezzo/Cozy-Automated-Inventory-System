-- The discontinued list now covers every vendor, from two kinds of signal:
--   'list'        -- a separate discontinued-items file (Olliix's emailed notification)
--   'vendor_file' -- the vendor's own inventory file flags the product (Gobi's Product
--                    Phase column, or a simple CSV vendor's status column). These are
--                    read live from the latest run; a row is only stored here once
--                    someone brings the product back, so the run can honor it.
-- normalized_upc holds whatever identifier the vendor is matched on (a normalized SKU
-- for SKU vendors such as Gobi), despite its name.
ALTER TABLE vendor_discontinued_items ADD COLUMN source TEXT NOT NULL DEFAULT 'list';
