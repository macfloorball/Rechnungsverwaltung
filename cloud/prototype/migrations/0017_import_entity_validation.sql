CREATE TABLE cloud_import_entity_checks (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 entry_index INTEGER NOT NULL,
 entry_id TEXT NOT NULL,
 entity_id TEXT NOT NULL,
 entity_type TEXT NOT NULL,
 PRIMARY KEY(account_id,import_id,run_id,entry_index),
 UNIQUE(account_id,import_id,run_id,entity_id),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TABLE cloud_import_entity_validations (
 account_id TEXT NOT NULL,
 import_id TEXT NOT NULL,
 codec TEXT NOT NULL CHECK(codec='ttc-import-v1'),
 body_schema INTEGER NOT NULL CHECK(body_schema=1),
 payload_schema INTEGER NOT NULL CHECK(payload_schema=1),
 session_revision INTEGER NOT NULL,
 container_attempt_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 entity_count INTEGER NOT NULL CHECK(entity_count>=0),
 file_count INTEGER NOT NULL CHECK(file_count>=0),
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 PRIMARY KEY(account_id,import_id,codec,body_schema,payload_schema,session_revision),
 FOREIGN KEY(account_id,import_id) REFERENCES cloud_import_sessions(account_id,import_id)
);
CREATE TRIGGER cloud_import_entity_validation_cas BEFORE INSERT ON cloud_import_entity_validations BEGIN
 SELECT RAISE(ABORT,'cloud_import_entity_validation_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_import_sessions s JOIN cloud_accounts a ON a.id=s.account_id AND a.is_active=1
  JOIN cloud_import_validations v ON v.account_id=s.account_id AND v.import_id=s.import_id
   AND v.session_revision=s.revision AND v.manifest_hash=s.manifest_hash
  WHERE s.account_id=NEW.account_id AND s.import_id=NEW.import_id AND s.state='active'
   AND s.revision=NEW.session_revision AND v.codec=NEW.codec AND v.attempt_id=NEW.container_attempt_id);
END;
CREATE TRIGGER cloud_import_entity_checks_validate BEFORE INSERT ON cloud_import_entity_validations
WHEN NOT EXISTS(SELECT 1 FROM cloud_import_entity_validations WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND codec=NEW.codec AND body_schema=NEW.body_schema AND payload_schema=NEW.payload_schema AND session_revision=NEW.session_revision)
BEGIN
 SELECT RAISE(ABORT,'cloud_import_entity_validation_conflict') WHERE
  (SELECT count(*) FROM cloud_import_entity_checks WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND run_id=NEW.run_id)!=NEW.entity_count
  OR (SELECT count(*) FROM cloud_import_validation_entries WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND attempt_id=NEW.container_attempt_id AND entry_type='file')!=NEW.file_count
  OR (SELECT count(*) FROM cloud_import_validation_entries WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND attempt_id=NEW.container_attempt_id AND entry_type!='file')!=NEW.entity_count
  OR EXISTS(SELECT 1 FROM cloud_import_entity_checks e WHERE e.account_id=NEW.account_id AND e.import_id=NEW.import_id AND e.run_id=NEW.run_id
   AND NOT EXISTS(SELECT 1 FROM cloud_import_validation_entries c WHERE c.account_id=e.account_id AND c.import_id=e.import_id AND c.attempt_id=NEW.container_attempt_id AND c.entry_index=e.entry_index AND c.entry_id=e.entry_id AND c.entry_type=e.entity_type AND c.entry_type!='file'));
END;
CREATE TRIGGER cloud_import_entity_validation_receipt AFTER INSERT ON cloud_import_entity_validations BEGIN
 UPDATE cloud_import_entity_validations SET receipt_json=json_object('importId',NEW.import_id,'codec',NEW.codec,
  'bodySchema',NEW.body_schema,'payloadSchema',NEW.payload_schema,'sessionRevision',NEW.session_revision,
  'entityCount',NEW.entity_count,'unvalidatedFileCount',NEW.file_count,'entityPayloads','valid',
  'referenceGraph','not_checked','fileSemantics','not_checked')
 WHERE account_id=NEW.account_id AND import_id=NEW.import_id AND codec=NEW.codec AND body_schema=NEW.body_schema AND payload_schema=NEW.payload_schema AND session_revision=NEW.session_revision;
END;
CREATE TRIGGER cloud_import_entity_check_immutable BEFORE UPDATE ON cloud_import_entity_checks
BEGIN SELECT RAISE(ABORT,'cloud_import_entity_validation_immutable'); END;
CREATE TRIGGER cloud_import_entity_validation_immutable BEFORE UPDATE ON cloud_import_entity_validations
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.import_id IS NOT OLD.import_id OR NEW.codec IS NOT OLD.codec
 OR NEW.body_schema IS NOT OLD.body_schema OR NEW.payload_schema IS NOT OLD.payload_schema
 OR NEW.session_revision IS NOT OLD.session_revision OR NEW.container_attempt_id IS NOT OLD.container_attempt_id
 OR NEW.run_id IS NOT OLD.run_id OR NEW.entity_count IS NOT OLD.entity_count OR NEW.file_count IS NOT OLD.file_count
BEGIN SELECT RAISE(ABORT,'cloud_import_entity_validation_immutable'); END;
CREATE TRIGGER cloud_import_entity_check_retained BEFORE DELETE ON cloud_import_entity_checks
WHEN EXISTS(SELECT 1 FROM cloud_import_entity_validations v WHERE v.account_id=OLD.account_id AND v.import_id=OLD.import_id AND v.run_id=OLD.run_id)
BEGIN SELECT RAISE(ABORT,'cloud_import_entity_validation_immutable'); END;
