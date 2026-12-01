-- Same UPC, different SKU in one vendor file (a SKU replaced while the old one is still
-- listed). Holds the row's own SKU, the matched Miva MPN and the other SKUs with their
-- quantities, as JSON text, so Run Review can show them and the "Miva MPN updates" export
-- can list them. NULL for every other row and for runs created before this migration.
ALTER TABLE reconciliation_rows ADD COLUMN sku_siblings TEXT;
