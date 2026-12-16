-- Keep the parts of a passkey that sign-in checks later. Until now only
-- its id, key and counter were saved, so every passkey read back as "not
-- backup eligible", and go-webauthn refused each synced one (phones,
-- Google Password Manager, iCloud Keychain) with "Backup Eligible flag
-- inconsistency" (owner report, 2026-12-16). Windows Hello passkeys are
-- not synced, which is why only they worked.
--
-- backup_eligible NULL marks a passkey saved before this migration: its
-- next sign-in supplies the flag and the row is filled in then.
ALTER TABLE core.webauthn_credentials
    ADD COLUMN backup_eligible     BOOLEAN,
    ADD COLUMN backup_state        BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN user_verified       BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN transports          TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN aaguid              TEXT NOT NULL DEFAULT '',
    ADD COLUMN attestation_type    TEXT NOT NULL DEFAULT '',
    ADD COLUMN attestation_format  TEXT NOT NULL DEFAULT '',
    ADD COLUMN last_used_at        TIMESTAMPTZ;
