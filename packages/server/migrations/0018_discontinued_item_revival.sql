-- "Bring back" for the cumulative discontinued list. Olliix repeats each item on its
-- weekday notification for about 7 days, so deleting a row would just re-add it the
-- next morning. Instead a revived row stays, marked with when, by whom, and which
-- discontinued date it carried at the time. A revived item is ignored by runs (it is
-- not "on the list") until a later notification lists it with a NEWER discontinued
-- date than revived_discontinued_date, meaning Olliix discontinued it again; that
-- clears the three columns and the item is back on the list.
ALTER TABLE vendor_discontinued_items ADD COLUMN revived_at TIMESTAMPTZ;
ALTER TABLE vendor_discontinued_items ADD COLUMN revived_by UUID;
ALTER TABLE vendor_discontinued_items ADD COLUMN revived_discontinued_date DATE;
