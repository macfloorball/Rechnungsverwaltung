CREATE TABLE cloud_password_reset_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES "user"(id),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  consumed_at INTEGER
);
CREATE TABLE cloud_password_reset_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  request_fingerprint TEXT NOT NULL,
  fingerprint_version INTEGER NOT NULL CHECK(fingerprint_version=1),
  token_hash TEXT NOT NULL,
  password_hash TEXT,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000)
);
-- Shared invariant for operator CLI and session-admin adapter: issuing a new
-- token invalidates every older unconsumed token in the same SQL transaction.
CREATE TRIGGER cloud_reset_issue AFTER INSERT ON cloud_password_reset_tokens BEGIN
  UPDATE cloud_password_reset_tokens SET revoked_at=unixepoch()*1000
    WHERE user_id=NEW.user_id AND id!=NEW.id AND consumed_at IS NULL AND revoked_at IS NULL;
END;
CREATE TRIGGER cloud_reset_replay BEFORE INSERT ON cloud_password_reset_requests BEGIN
  SELECT RAISE(ABORT,'cloud_reset_rejected') WHERE EXISTS(
    SELECT 1 FROM cloud_password_reset_requests WHERE request_id=NEW.request_id
      AND (request_fingerprint!=NEW.request_fingerprint OR fingerprint_version!=NEW.fingerprint_version));
END;
CREATE TRIGGER cloud_reset_validate BEFORE INSERT ON cloud_password_reset_requests
WHEN NOT EXISTS(SELECT 1 FROM cloud_password_reset_requests WHERE request_id=NEW.request_id)
BEGIN
  SELECT RAISE(ABORT,'cloud_reset_rejected') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_password_reset_tokens t JOIN "account" a
      ON a.userId=t.user_id AND a.providerId='credential'
    WHERE t.token_hash=NEW.token_hash AND t.expires_at>unixepoch()*1000
      AND t.revoked_at IS NULL AND t.consumed_at IS NULL);
  SELECT RAISE(ABORT,'cloud_reset_rejected') WHERE NEW.password_hash IS NULL;
END;
CREATE TRIGGER cloud_reset_apply AFTER INSERT ON cloud_password_reset_requests BEGIN
  UPDATE "account" SET password=NEW.password_hash,updatedAt=unixepoch()*1000
    WHERE providerId='credential' AND userId=(SELECT user_id FROM cloud_password_reset_tokens WHERE token_hash=NEW.token_hash);
  UPDATE "user" SET updatedAt=unixepoch()*1000
    WHERE id=(SELECT user_id FROM cloud_password_reset_tokens WHERE token_hash=NEW.token_hash);
  DELETE FROM "session" WHERE userId=(SELECT user_id FROM cloud_password_reset_tokens WHERE token_hash=NEW.token_hash);
  UPDATE cloud_password_reset_tokens SET consumed_at=unixepoch()*1000 WHERE token_hash=NEW.token_hash;
  UPDATE cloud_password_reset_requests SET password_hash=NULL WHERE request_id=NEW.request_id;
END;
