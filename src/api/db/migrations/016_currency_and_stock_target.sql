-- Currency is a household-wide setting, not per user: everyone shares the
-- lists and the prices on them, so a per-user currency would render the same
-- basket differently for each member. EUR is the default.
ALTER TABLE households ADD COLUMN currency CHAR(3) NOT NULL DEFAULT 'EUR' AFTER archive_days;

-- Target quantity is the "full" level for a stock item, so the UI can show a
-- real fill level instead of guessing one from the other items. NULL means the
-- household has not set a target and the bar falls back to a low/ok indicator.
ALTER TABLE stock ADD COLUMN target_quantity DECIMAL(8,2) NULL AFTER quantity;
