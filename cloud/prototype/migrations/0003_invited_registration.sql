ALTER TABLE cloud_accounts ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN(0,1));
CREATE TABLE cloud_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  target_email TEXT,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  consumed_by TEXT REFERENCES "user"(id),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000)
);
CREATE TABLE cloud_registrations (
  registration_id TEXT PRIMARY KEY NOT NULL,
  request_fingerprint TEXT NOT NULL,
  fingerprint_version INTEGER NOT NULL CHECK(fingerprint_version=1),
  invitation_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  domain_id TEXT NOT NULL,
  password_hash TEXT,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000)
);
CREATE TABLE cloud_auth_rate_limits (
  scope TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(scope,window)
);

CREATE TRIGGER cloud_registration_replay BEFORE INSERT ON cloud_registrations BEGIN
  SELECT RAISE(ABORT,'cloud_registration_rejected') WHERE EXISTS(
    SELECT 1 FROM cloud_registrations WHERE registration_id=NEW.registration_id
      AND (request_fingerprint!=NEW.request_fingerprint OR fingerprint_version!=NEW.fingerprint_version));
END;
CREATE TRIGGER cloud_registration_validate BEFORE INSERT ON cloud_registrations
WHEN NOT EXISTS(SELECT 1 FROM cloud_registrations WHERE registration_id=NEW.registration_id)
BEGIN
  SELECT RAISE(ABORT,'cloud_registration_rejected') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_invitations WHERE code_hash=NEW.invitation_hash
      AND revoked_at IS NULL AND consumed_by IS NULL AND expires_at>unixepoch()*1000
      AND (target_email IS NULL OR target_email=NEW.email));
  SELECT RAISE(ABORT,'cloud_registration_rejected') WHERE EXISTS(SELECT 1 FROM "user" WHERE email=NEW.email);
  SELECT RAISE(ABORT,'cloud_registration_rejected') WHERE NEW.password_hash IS NULL;
END;
CREATE TRIGGER cloud_registration_apply AFTER INSERT ON cloud_registrations BEGIN
  INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt)
    VALUES(NEW.user_id,NEW.name,NEW.email,0,unixepoch()*1000,unixepoch()*1000);
  INSERT INTO "account"(id,accountId,providerId,userId,password,createdAt,updatedAt)
    VALUES(NEW.credential_id,NEW.user_id,'credential',NEW.user_id,NEW.password_hash,unixepoch()*1000,unixepoch()*1000);
  INSERT INTO cloud_accounts(id,auth_subject) VALUES(NEW.domain_id,NEW.user_id);
  UPDATE cloud_invitations SET consumed_by=NEW.user_id WHERE code_hash=NEW.invitation_hash;
  -- Keep only the keyed request fingerprint for retry; no duplicate password hash.
  UPDATE cloud_registrations SET password_hash=NULL WHERE registration_id=NEW.registration_id;
END;
