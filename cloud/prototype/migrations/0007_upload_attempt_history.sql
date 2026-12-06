-- Keep every attempt key across upload-ID retries. A cleanup confirmation is
-- an observation, never permission to forget the key or ignore a late writer.
CREATE TABLE cloud_file_upload_attempts (
  account_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  blob_id TEXT NOT NULL,
  temp_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN('active','completed','failed','expired')),
  lease_until INTEGER NOT NULL,
  cleanup_state TEXT NOT NULL DEFAULT 'pending' CHECK(cleanup_state IN('pending','claimed','confirmed')),
  cleanup_generation INTEGER NOT NULL DEFAULT 0,
  cleanup_claim TEXT,
  cleanup_claim_until INTEGER,
  cleanup_confirmed_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  PRIMARY KEY(account_id,lease_token),
  FOREIGN KEY(account_id,upload_id) REFERENCES cloud_file_uploads(account_id,id),
  CHECK(instr(temp_key,'_tmp/'||account_id||'/')=1)
);
INSERT INTO cloud_file_upload_attempts(account_id,lease_token,upload_id,file_id,blob_id,temp_key,status,lease_until)
  SELECT account_id,lease_token,id,file_id,blob_id,temp_key,status,lease_until FROM cloud_file_uploads;
CREATE INDEX cloud_file_attempt_upload ON cloud_file_upload_attempts(account_id,upload_id,file_id);
CREATE TRIGGER cloud_file_attempt_identity BEFORE UPDATE ON cloud_file_upload_attempts
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.lease_token IS NOT OLD.lease_token
  OR NEW.upload_id IS NOT OLD.upload_id OR NEW.file_id IS NOT OLD.file_id
  OR NEW.blob_id IS NOT OLD.blob_id OR NEW.temp_key IS NOT OLD.temp_key
BEGIN SELECT RAISE(ABORT,'cloud_attempt_identity'); END;
CREATE TRIGGER cloud_upload_identity BEFORE UPDATE ON cloud_file_uploads
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.id IS NOT OLD.id
  OR NEW.file_id IS NOT OLD.file_id OR NEW.blob_id IS NOT OLD.blob_id
  OR (NEW.lease_token=OLD.lease_token AND NEW.temp_key IS NOT OLD.temp_key)
BEGIN SELECT RAISE(ABORT,'cloud_upload_identity'); END;
CREATE TRIGGER cloud_file_attempt_insert AFTER INSERT ON cloud_file_uploads BEGIN
  INSERT INTO cloud_file_upload_attempts(account_id,lease_token,upload_id,file_id,blob_id,temp_key,status,lease_until)
    VALUES(NEW.account_id,NEW.lease_token,NEW.id,NEW.file_id,NEW.blob_id,NEW.temp_key,NEW.status,NEW.lease_until);
END;
CREATE TRIGGER cloud_file_attempt_update AFTER UPDATE ON cloud_file_uploads BEGIN
  INSERT INTO cloud_file_upload_attempts(account_id,lease_token,upload_id,file_id,blob_id,temp_key,status,lease_until)
    VALUES(NEW.account_id,NEW.lease_token,NEW.id,NEW.file_id,NEW.blob_id,NEW.temp_key,NEW.status,NEW.lease_until)
    ON CONFLICT(account_id,lease_token) DO UPDATE SET status=excluded.status,
      lease_until=excluded.lease_until,updated_at=unixepoch()*1000;
  UPDATE cloud_file_upload_attempts SET status=CASE WHEN OLD.status='active' THEN 'expired' ELSE OLD.status END,
    updated_at=unixepoch()*1000 WHERE account_id=OLD.account_id AND lease_token=OLD.lease_token
      AND OLD.lease_token!=NEW.lease_token;
END;
