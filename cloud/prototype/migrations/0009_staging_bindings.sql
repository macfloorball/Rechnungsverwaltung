CREATE TABLE cloud_file_bindings (
 account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
 operation_id TEXT NOT NULL,
 file_id TEXT NOT NULL,
 entity_id TEXT NOT NULL,
 expected_revision INTEGER NOT NULL CHECK(expected_revision>=0),
 content_hash TEXT NOT NULL,
 checked_blob_id TEXT NOT NULL,
 checked_sha256 TEXT NOT NULL,
 checked_size INTEGER NOT NULL,
 checked_mime_type TEXT NOT NULL,
 checked_role TEXT NOT NULL,
 checked_entity_type TEXT NOT NULL,
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,operation_id),
 FOREIGN KEY(account_id,file_id) REFERENCES cloud_file_assets(account_id,id),
 FOREIGN KEY(account_id,entity_id) REFERENCES cloud_entities(account_id,entity_id)
);
CREATE TRIGGER cloud_file_binding_replay BEFORE INSERT ON cloud_file_bindings BEGIN
 SELECT RAISE(ABORT,'cloud_file_binding_replay') WHERE EXISTS(
  SELECT 1 FROM cloud_file_bindings WHERE account_id=NEW.account_id
   AND operation_id=NEW.operation_id AND content_hash!=NEW.content_hash);
END;
CREATE TRIGGER cloud_file_binding_validate BEFORE INSERT ON cloud_file_bindings
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_bindings WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_file_missing') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_assets WHERE account_id=NEW.account_id AND id=NEW.file_id);
 SELECT RAISE(ABORT,'cloud_file_account_inactive') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
 SELECT RAISE(ABORT,'cloud_file_binding_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_assets a
  JOIN cloud_file_blobs b ON b.account_id=a.account_id AND b.id=a.blob_id
  JOIN cloud_entities e ON e.account_id=a.account_id AND e.entity_id=NEW.entity_id AND e.entity_type=a.entity_type
  WHERE a.account_id=NEW.account_id AND a.id=NEW.file_id AND a.revision=NEW.expected_revision
   AND a.binding_state='staged' AND a.entity_id IS NULL AND a.status='reserved'
   AND b.status='verified' AND b.verified_at IS NOT NULL AND b.sha256=a.sha256 AND b.size=a.size
   AND e.tombstone=0 AND a.blob_id=NEW.checked_blob_id AND a.sha256=NEW.checked_sha256
   AND a.size=NEW.checked_size AND a.mime_type=NEW.checked_mime_type
   AND a.role=NEW.checked_role AND a.entity_type=NEW.checked_entity_type);
 -- A historical slot remains occupied even after logical trash. Binding cannot
 -- turn a separate PDF deletion into permission to replace immutable history.
 SELECT RAISE(ABORT,'cloud_file_history_conflict') WHERE EXISTS(
  SELECT 1 FROM cloud_file_assets candidate JOIN cloud_entities e
   ON e.account_id=candidate.account_id AND e.entity_id=NEW.entity_id
  JOIN cloud_file_assets old ON old.account_id=e.account_id AND old.entity_id=e.entity_id
   AND old.role=candidate.role AND old.binding_state='bound' AND old.id!=candidate.id
  WHERE candidate.account_id=NEW.account_id AND candidate.id=NEW.file_id
   AND (e.finalized=1 OR COALESCE(json_extract(e.payload_json,'$.row.is_archived.value'),0)=1));
END;
CREATE TRIGGER cloud_file_binding_apply AFTER INSERT ON cloud_file_bindings BEGIN
 UPDATE cloud_file_assets SET entity_id=NEW.entity_id,binding_state='bound',status='available',
  revision=revision+1,updated_at=NEW.created_at
 WHERE account_id=NEW.account_id AND id=NEW.file_id AND revision=NEW.expected_revision
  AND binding_state='staged' AND status='reserved';
 UPDATE cloud_file_bindings SET receipt_json=(SELECT json_object('operationId',NEW.operation_id,
  'fileId',id,'entityId',entity_id,'revision',revision,'status',status,'bindingState',binding_state,
  'sha256',sha256,'size',size)
  FROM cloud_file_assets WHERE account_id=NEW.account_id AND id=NEW.file_id)
 WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id;
END;
CREATE TRIGGER cloud_file_binding_once BEFORE UPDATE ON cloud_file_assets
WHEN OLD.binding_state='bound' AND (NEW.binding_state IS NOT OLD.binding_state
 OR NEW.entity_id IS NOT OLD.entity_id OR NEW.entity_type IS NOT OLD.entity_type)
BEGIN
 SELECT RAISE(ABORT,'cloud_file_rebinding_forbidden');
END;
