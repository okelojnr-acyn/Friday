-- A phone number for sign-in codes by SMS (2026-12-24). E.164 ("+254712345678"),
-- "" when none. Saved only after a code sent to that phone was typed back
-- (auth/phone.go), so nobody can point another person's account at their number.
ALTER TABLE core.users ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_key ON core.users (phone) WHERE phone <> '';
-- The code that proves a phone is yours: purpose 'phone:<E.164>' (like 'supplier:%').
ALTER TABLE core.otp_codes DROP CONSTRAINT otp_codes_purpose_check;
ALTER TABLE core.otp_codes ADD CONSTRAINT otp_codes_purpose_check
    CHECK (purpose IN ('signup', 'login', 'invite') OR purpose LIKE 'supplier:%' OR purpose LIKE 'phone:%');
