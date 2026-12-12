-- Hidden descriptor spool avoids an unbounded in-memory manifest/UUID set.
CREATE TABLE cloud_import_validation_entries (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 attempt_id TEXT NOT NULL,
 entry_index INTEGER NOT NULL CHECK(entry_index>=0),
 entry_id TEXT NOT NULL,
 entry_type TEXT NOT NULL,
 byte_length INTEGER NOT NULL CHECK(byte_length>=0),
 sha256 TEXT NOT NULL CHECK(length(sha256)=64),
 body_offset INTEGER NOT NULL CHECK(body_offset>=0),
 PRIMARY KEY(account_id,import_id,attempt_id,entry_index),
 UNIQUE(account_id,import_id,attempt_id,entry_id),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TABLE cloud_import_validations (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 codec TEXT NOT NULL CHECK(codec='ttc-import-v1'),
 session_revision INTEGER NOT NULL CHECK(session_revision>=0),
 manifest_hash TEXT NOT NULL,
 entry_count INTEGER NOT NULL CHECK(entry_count>=0),
 total_bytes INTEGER NOT NULL CHECK(total_bytes>=0),
 attempt_id TEXT NOT NULL,
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 PRIMARY KEY(account_id,import_id,codec,session_revision),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TRIGGER cloud_import_validation_cas BEFORE INSERT ON cloud_import_validations BEGIN
 SELECT RAISE(ABORT,'cloud_import_validation_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_import_sessions s JOIN cloud_accounts a ON a.id=s.account_id AND a.is_active=1
  WHERE s.account_id=NEW.account_id AND s.import_id=NEW.import_id AND s.state='active'
   AND s.revision=NEW.session_revision AND s.manifest_hash=NEW.manifest_hash AND s.received_count=s.packet_count);
END;
CREATE TRIGGER cloud_import_validation_entries_check BEFORE INSERT ON cloud_import_validations
WHEN NOT EXISTS(SELECT 1 FROM cloud_import_validations WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND codec=NEW.codec AND session_revision=NEW.session_revision)
BEGIN
 SELECT RAISE(ABORT,'cloud_import_validation_conflict') WHERE
  (SELECT count(*) FROM cloud_import_validation_entries WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND attempt_id=NEW.attempt_id)!=NEW.entry_count
  OR (SELECT COALESCE(sum(byte_length),0) FROM cloud_import_validation_entries WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND attempt_id=NEW.attempt_id)!=NEW.total_bytes;
END;
CREATE TRIGGER cloud_import_validation_receipt AFTER INSERT ON cloud_import_validations BEGIN
 UPDATE cloud_import_validations SET receipt_json=json_object('importId',NEW.import_id,'codec',NEW.codec,
  'sessionRevision',NEW.session_revision,'manifestHash',NEW.manifest_hash,'entryCount',NEW.entry_count,
  'totalBytes',NEW.total_bytes,'containerIntegrity','valid')
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND codec=NEW.codec AND session_revision=NEW.session_revision;
END;
CREATE TRIGGER cloud_import_validation_identity BEFORE UPDATE ON cloud_import_validations
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.import_id IS NOT OLD.import_id OR NEW.codec IS NOT OLD.codec
 OR NEW.session_revision IS NOT OLD.session_revision OR NEW.manifest_hash IS NOT OLD.manifest_hash
 OR NEW.entry_count IS NOT OLD.entry_count OR NEW.total_bytes IS NOT OLD.total_bytes OR NEW.attempt_id IS NOT OLD.attempt_id
BEGIN SELECT RAISE(ABORT,'cloud_import_validation_immutable'); END;
CREATE TRIGGER cloud_import_validation_entry_immutable BEFORE UPDATE ON cloud_import_validation_entries
BEGIN SELECT RAISE(ABORT,'cloud_import_validation_immutable'); END;
CREATE TRIGGER cloud_import_validation_entry_retained BEFORE DELETE ON cloud_import_validation_entries
WHEN EXISTS(SELECT 1 FROM cloud_import_validations v WHERE v.account_id=OLD.account_id AND v.import_id=OLD.import_id AND v.attempt_id=OLD.attempt_id)
BEGIN SELECT RAISE(ABORT,'cloud_import_validation_immutable'); END;
