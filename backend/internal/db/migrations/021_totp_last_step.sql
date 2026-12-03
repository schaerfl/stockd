-- totp_last_step: TOTP replay protection, the last accepted 30 s time step
-- (HOTP counter) of the user's TOTP secret. A code is only accepted for a
-- newer step. NULL when no code was accepted since the secret was
-- (re)generated or cleared.
-- password_hash_raw: 1 when password_hash is the hash of the password as
-- typed (written by the Go server). 0 (default, also for rows the Bun backend
-- writes during a rollout) when it may be the hash of the sanitised password
-- (the Bun register sanitised it), which login then also accepts.
-- Additive: the Bun backend never reads either column.
ALTER TABLE users
  ADD COLUMN totp_last_step BIGINT NULL,
  ADD COLUMN password_hash_raw TINYINT(1) NOT NULL DEFAULT 0
