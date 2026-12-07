-- Stable logical blob identities retain legacy columns as read-only history.
-- All operational routing and verification uses the immutable pinned generation.
CREATE TABLE cloud_file_generations (
 account_id TEXT NOT NULL,
 id TEXT NOT NULL,
 blob_id TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN('reserved','uploading','verified','failed','retired')),
 verified_at INTEGER,
 created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,id),
 UNIQUE(account_id,blob_id,id),
 FOREIGN KEY(account_id,blob_id) REFERENCES cloud_file_blobs(account_id,id)
);
ALTER TABLE cloud_file_blobs ADD COLUMN current_generation_id TEXT;
ALTER TABLE cloud_file_assets ADD COLUMN generation_id TEXT;
ALTER TABLE cloud_file_uploads ADD COLUMN generation_id TEXT;
ALTER TABLE cloud_file_upload_attempts ADD COLUMN generation_id TEXT;
ALTER TABLE cloud_file_upload_commits ADD COLUMN generation_id TEXT;
ALTER TABLE cloud_file_bindings ADD COLUMN checked_generation_id TEXT;
-- Trusted backfill must not revive activity, rewrite attempt timestamps, or
-- reject already expired completed/late-active uploads. Restore the write
-- gates before this migration returns to application code.
DROP TRIGGER cloud_staging_upload_update_guard;
DROP TRIGGER cloud_file_attempt_update;
INSERT INTO cloud_file_generations(account_id,id,blob_id,object_key,status,verified_at,created_at,updated_at)
 SELECT account_id,id,id,object_key,CASE status WHEN 'deleted' THEN 'retired' ELSE status END,verified_at,created_at,updated_at FROM cloud_file_blobs;
UPDATE cloud_file_blobs SET current_generation_id=id;
UPDATE cloud_file_assets SET generation_id=blob_id;
UPDATE cloud_file_uploads SET generation_id=blob_id;
UPDATE cloud_file_upload_attempts SET generation_id=blob_id;
UPDATE cloud_file_upload_commits SET generation_id=(SELECT generation_id FROM cloud_file_uploads u WHERE u.account_id=cloud_file_upload_commits.account_id AND u.id=cloud_file_upload_commits.upload_id);
UPDATE cloud_file_bindings SET checked_generation_id=(SELECT generation_id FROM cloud_file_assets a WHERE a.account_id=cloud_file_bindings.account_id AND a.id=cloud_file_bindings.file_id);
CREATE TRIGGER cloud_staging_upload_update_guard BEFORE UPDATE ON cloud_file_uploads
WHEN NEW.status IN('active','completed') BEGIN
 SELECT RAISE(ABORT,'cloud_staging_expired') WHERE EXISTS(
  SELECT 1 FROM cloud_file_staging_expirations WHERE account_id=NEW.account_id AND file_id=NEW.file_id);
END;
CREATE TRIGGER cloud_generation_identity BEFORE UPDATE ON cloud_file_generations
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.id IS NOT OLD.id OR NEW.blob_id IS NOT OLD.blob_id OR NEW.object_key IS NOT OLD.object_key
BEGIN SELECT RAISE(ABORT,'cloud_generation_identity'); END;
CREATE TRIGGER cloud_generation_retained BEFORE DELETE ON cloud_file_generations
BEGIN SELECT RAISE(ABORT,'cloud_generation_retained'); END;
CREATE TRIGGER cloud_blob_legacy_readonly BEFORE UPDATE ON cloud_file_blobs
WHEN NEW.status IS NOT OLD.status OR NEW.verified_at IS NOT OLD.verified_at OR NEW.updated_at IS NOT OLD.updated_at
BEGIN SELECT RAISE(ABORT,'cloud_blob_legacy_readonly'); END;
CREATE TRIGGER cloud_blob_head_guard BEFORE UPDATE OF current_generation_id ON cloud_file_blobs
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_generations g WHERE g.account_id=NEW.account_id AND g.blob_id=NEW.id AND g.id=NEW.current_generation_id AND g.status IN('reserved','verified'))
BEGIN SELECT RAISE(ABORT,'cloud_generation_head'); END;
CREATE TRIGGER cloud_blob_generation_initial AFTER INSERT ON cloud_file_blobs BEGIN
 INSERT INTO cloud_file_generations(account_id,id,blob_id,object_key) VALUES(NEW.account_id,NEW.id,NEW.id,NEW.object_key);
 UPDATE cloud_file_blobs SET current_generation_id=NEW.id WHERE account_id=NEW.account_id AND id=NEW.id;
END;
CREATE TRIGGER cloud_asset_generation_insert BEFORE INSERT ON cloud_file_assets
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_generations g JOIN cloud_file_blobs b ON b.account_id=g.account_id AND b.id=g.blob_id
 WHERE g.account_id=NEW.account_id AND g.blob_id=NEW.blob_id AND g.id=NEW.generation_id AND g.status!='retired' AND b.sha256=NEW.sha256 AND b.size=NEW.size)
BEGIN SELECT RAISE(ABORT,'cloud_file_generation'); END;
CREATE TRIGGER cloud_asset_generation_identity BEFORE UPDATE ON cloud_file_assets
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.id IS NOT OLD.id OR NEW.blob_id IS NOT OLD.blob_id OR NEW.generation_id IS NOT OLD.generation_id
BEGIN SELECT RAISE(ABORT,'cloud_file_generation_identity'); END;
CREATE TRIGGER cloud_upload_generation_insert BEFORE INSERT ON cloud_file_uploads
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_assets a JOIN cloud_file_generations g ON g.account_id=a.account_id AND g.blob_id=a.blob_id AND g.id=a.generation_id
 WHERE a.account_id=NEW.account_id AND a.id=NEW.file_id AND a.blob_id=NEW.blob_id AND a.generation_id=NEW.generation_id AND g.status!='retired')
BEGIN SELECT RAISE(ABORT,'cloud_upload_generation'); END;
CREATE TRIGGER cloud_upload_generation_identity BEFORE UPDATE ON cloud_file_uploads
WHEN NEW.generation_id IS NOT OLD.generation_id
BEGIN SELECT RAISE(ABORT,'cloud_upload_generation'); END;
CREATE TRIGGER cloud_attempt_generation_insert BEFORE INSERT ON cloud_file_upload_attempts
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_uploads u WHERE u.account_id=NEW.account_id AND u.id=NEW.upload_id AND u.blob_id=NEW.blob_id AND u.generation_id=NEW.generation_id)
BEGIN SELECT RAISE(ABORT,'cloud_attempt_generation'); END;
CREATE TRIGGER cloud_attempt_generation_identity BEFORE UPDATE ON cloud_file_upload_attempts
WHEN NEW.generation_id IS NOT OLD.generation_id
BEGIN SELECT RAISE(ABORT,'cloud_attempt_generation'); END;
CREATE TRIGGER cloud_commit_generation_guard BEFORE INSERT ON cloud_file_upload_commits
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_uploads u JOIN cloud_file_generations g ON g.account_id=u.account_id AND g.blob_id=u.blob_id AND g.id=u.generation_id
 WHERE u.account_id=NEW.account_id AND u.id=NEW.upload_id AND u.generation_id=NEW.generation_id AND g.status!='retired')
BEGIN SELECT RAISE(ABORT,'cloud_upload_generation'); END;
CREATE TRIGGER cloud_commit_generation_identity BEFORE UPDATE ON cloud_file_upload_commits
WHEN NEW.generation_id IS NOT OLD.generation_id
BEGIN SELECT RAISE(ABORT,'cloud_upload_generation'); END;
DROP INDEX cloud_file_upload_active;
CREATE UNIQUE INDEX cloud_file_upload_active ON cloud_file_uploads(account_id,blob_id,generation_id) WHERE status='active';

DROP TRIGGER cloud_file_reservation_apply;
CREATE TRIGGER cloud_file_reservation_apply AFTER INSERT ON cloud_file_reservations BEGIN
  INSERT INTO cloud_file_blobs(account_id,id,sha256,size,object_key)
    SELECT NEW.account_id,json_extract(value,'$.blobCandidate'),json_extract(value,'$.sha256'),
      json_extract(value,'$.size'),json_extract(value,'$.objectKeyCandidate')
    FROM json_each(NEW.files_json) WHERE 1
    ON CONFLICT(account_id,sha256,size) DO NOTHING;
  INSERT INTO cloud_file_assets(account_id,id,blob_id,role,entity_type,entity_id,binding_state,mime_type,sha256,size,generation_id)
    SELECT NEW.account_id,json_extract(file.value,'$.fileId'),blob.id,
      json_extract(file.value,'$.role'),json_extract(file.value,'$.entityType'),
      json_extract(file.value,'$.binding.entityId'),
      CASE json_extract(file.value,'$.binding.mode') WHEN 'existing' THEN 'bound' ELSE 'staged' END,
      json_extract(file.value,'$.mimeType'),blob.sha256,blob.size,blob.current_generation_id
    FROM json_each(NEW.files_json) file JOIN cloud_file_blobs blob ON blob.account_id=NEW.account_id
      AND blob.sha256=json_extract(file.value,'$.sha256') AND blob.size=json_extract(file.value,'$.size');
  UPDATE cloud_file_reservations SET receipt_json=json_object('operationId',NEW.operation_id,
    'files',json((SELECT json_group_array(json(value)) FROM (
      SELECT json_object('fileId',asset.id,'blobId',asset.blob_id,
      'status',asset.status,'bindingState',asset.binding_state,'size',asset.size,'sha256',asset.sha256)
        AS value FROM json_each(NEW.files_json) file JOIN cloud_file_assets asset
        ON asset.account_id=NEW.account_id AND asset.id=json_extract(file.value,'$.fileId')
        ORDER BY CAST(file.key AS INTEGER)))))
    WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id;
END;

DROP TRIGGER cloud_file_publish_guard;
CREATE TRIGGER cloud_file_publish_guard BEFORE UPDATE ON cloud_file_assets
WHEN NEW.status='available'
BEGIN
  SELECT RAISE(ABORT,'cloud_file_not_verified') WHERE NEW.binding_state!='bound' OR NOT EXISTS(
    SELECT 1 FROM cloud_file_blobs b JOIN cloud_file_generations g ON g.account_id=b.account_id AND g.blob_id=b.id
    WHERE b.account_id=NEW.account_id AND b.id=NEW.blob_id AND g.id=NEW.generation_id
      AND g.status='verified' AND g.verified_at IS NOT NULL AND b.sha256=NEW.sha256 AND b.size=NEW.size);
  SELECT RAISE(ABORT,'cloud_file_binding_conflict') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_entities e WHERE e.account_id=NEW.account_id AND e.entity_id=NEW.entity_id
      AND e.entity_type=NEW.entity_type AND e.tombstone=0);
END;

DROP TRIGGER cloud_file_upload_commit_apply;
CREATE TRIGGER cloud_file_upload_commit_apply AFTER INSERT ON cloud_file_upload_commits BEGIN
  UPDATE cloud_file_generations SET status='verified',verified_at=unixepoch()*1000,updated_at=unixepoch()*1000
    WHERE account_id=NEW.account_id AND id=(SELECT generation_id FROM cloud_file_uploads WHERE account_id=NEW.account_id AND id=NEW.upload_id);
  UPDATE cloud_file_assets SET status='available',updated_at=unixepoch()*1000
    WHERE account_id=NEW.account_id AND id=(SELECT file_id FROM cloud_file_uploads WHERE account_id=NEW.account_id AND id=NEW.upload_id)
      AND binding_state='bound';
  UPDATE cloud_file_uploads SET status='completed',updated_at=unixepoch()*1000,
    receipt_json=(SELECT json_object('uploadId',NEW.upload_id,'fileId',f.id,'status',f.status,'sha256',f.sha256,'size',f.size)
      FROM cloud_file_assets f WHERE f.account_id=NEW.account_id AND f.id=cloud_file_uploads.file_id)
    WHERE account_id=NEW.account_id AND id=NEW.upload_id;
END;

DROP TRIGGER cloud_file_attempt_insert;
CREATE TRIGGER cloud_file_attempt_insert AFTER INSERT ON cloud_file_uploads BEGIN
  INSERT INTO cloud_file_upload_attempts(account_id,lease_token,upload_id,file_id,blob_id,temp_key,status,lease_until,generation_id)
    VALUES(NEW.account_id,NEW.lease_token,NEW.id,NEW.file_id,NEW.blob_id,NEW.temp_key,NEW.status,NEW.lease_until,NEW.generation_id);
END;

DROP TRIGGER IF EXISTS cloud_file_attempt_update;
CREATE TRIGGER cloud_file_attempt_update AFTER UPDATE ON cloud_file_uploads BEGIN
  INSERT INTO cloud_file_upload_attempts(account_id,lease_token,upload_id,file_id,blob_id,temp_key,status,lease_until,generation_id)
    VALUES(NEW.account_id,NEW.lease_token,NEW.id,NEW.file_id,NEW.blob_id,NEW.temp_key,NEW.status,NEW.lease_until,NEW.generation_id)
    ON CONFLICT(account_id,lease_token) DO UPDATE SET status=excluded.status,
      lease_until=excluded.lease_until,updated_at=unixepoch()*1000;
  UPDATE cloud_file_upload_attempts SET status=CASE WHEN OLD.status='active' THEN 'expired' ELSE OLD.status END,
    updated_at=unixepoch()*1000 WHERE account_id=OLD.account_id AND lease_token=OLD.lease_token
      AND OLD.lease_token!=NEW.lease_token;
END;

DROP TRIGGER cloud_file_binding_validate;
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
  JOIN cloud_file_generations g ON g.account_id=a.account_id AND g.blob_id=a.blob_id AND g.id=a.generation_id
  JOIN cloud_entities e ON e.account_id=a.account_id AND e.entity_id=NEW.entity_id AND e.entity_type=a.entity_type
  WHERE a.account_id=NEW.account_id AND a.id=NEW.file_id AND a.revision=NEW.expected_revision
   AND a.binding_state='staged' AND a.entity_id IS NULL AND a.status='reserved'
   AND g.status='verified' AND g.verified_at IS NOT NULL AND a.generation_id=NEW.checked_generation_id AND b.sha256=a.sha256 AND b.size=a.size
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
