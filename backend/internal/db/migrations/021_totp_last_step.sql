-- TOTP replay protection: the last accepted 30 s time step (HOTP counter) of
-- the user's TOTP secret. A code is only accepted for a newer step. NULL when
-- no code was accepted since the secret was (re)generated or cleared.
-- Additive: the Bun backend never reads or writes it.
ALTER TABLE users ADD COLUMN totp_last_step BIGINT NULL
