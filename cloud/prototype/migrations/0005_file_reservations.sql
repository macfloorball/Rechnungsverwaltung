-- Inactive file-transfer foundation; legacy HTTP upload is replaced in the
-- subsequent verified-byte-flow unit, not silently connected to this schema.
CREATE TABLE cloud_file_blobs (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  size INTEGER NOT NULL CHECK(size>0 AND size<=10000000),
  object_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN('reserved','uploading','verified','failed','deleted')),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  verified_at INTEGER,
  PRIMARY KEY(account_id,id),
  UNIQUE(account_id,sha256,size)
);
CREATE TABLE cloud_file_assets (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  blob_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN('invoice_pdf','profile_logo','invoice_logo_snapshot','profile_signature','invoice_signature')),
  entity_type TEXT NOT NULL CHECK(entity_type IN('organizations','invoices')),
  entity_id TEXT,
  binding_state TEXT NOT NULL CHECK(binding_state IN('staged','bound')),
  mime_type TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  size INTEGER NOT NULL CHECK(size>0 AND size<=CASE WHEN role='invoice_pdf' THEN 10000000 ELSE 2000000 END),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN('reserved','available','failed','deleted')),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  deleted_at INTEGER,
  purge_after INTEGER,
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(account_id,blob_id) REFERENCES cloud_file_blobs(account_id,id),
  FOREIGN KEY(account_id,entity_id) REFERENCES cloud_entities(account_id,entity_id),
  CHECK((role IN('profile_logo','profile_signature') AND entity_type='organizations')
    OR (role IN('invoice_pdf','invoice_logo_snapshot','invoice_signature') AND entity_type='invoices')),
  CHECK((role='invoice_pdf' AND mime_type='application/pdf')
    OR (role IN('profile_signature','invoice_signature') AND mime_type='image/png')
    OR (role IN('profile_logo','invoice_logo_snapshot') AND mime_type IN('image/png','image/jpeg'))),
  CHECK((binding_state='staged' AND entity_id IS NULL) OR (binding_state='bound' AND entity_id IS NOT NULL)),
  CHECK(status!='available' OR binding_state='bound'),
  CHECK((status='deleted' AND deleted_at IS NOT NULL AND purge_after=deleted_at+604800000)
    OR (status!='deleted' AND deleted_at IS NULL AND purge_after IS NULL))
);
CREATE UNIQUE INDEX cloud_file_role_slot ON cloud_file_assets(account_id,entity_id,role)
  WHERE binding_state='bound' AND status!='deleted';
CREATE TABLE cloud_file_reservations (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  files_json TEXT NOT NULL CHECK(json_valid(files_json)),
  receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  PRIMARY KEY(account_id,operation_id)
);

CREATE TRIGGER cloud_file_initial_status BEFORE INSERT ON cloud_file_assets
WHEN NEW.status!='reserved'
BEGIN
  SELECT RAISE(ABORT,'cloud_file_initial_status');
END;
CREATE TRIGGER cloud_blob_metadata_immutable BEFORE UPDATE ON cloud_file_blobs
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.id IS NOT OLD.id
  OR NEW.sha256 IS NOT OLD.sha256 OR NEW.size IS NOT OLD.size OR NEW.object_key IS NOT OLD.object_key
BEGIN
  SELECT RAISE(ABORT,'cloud_blob_metadata_immutable');
END;

CREATE TRIGGER cloud_file_reservation_replay BEFORE INSERT ON cloud_file_reservations BEGIN
  SELECT RAISE(ABORT,'cloud_file_account_inactive') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
  SELECT RAISE(ABORT,'cloud_file_replay_conflict') WHERE EXISTS(
    SELECT 1 FROM cloud_file_reservations WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id
      AND content_hash!=NEW.content_hash);
END;
CREATE TRIGGER cloud_file_reservation_validate BEFORE INSERT ON cloud_file_reservations
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_reservations WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id)
BEGIN
  SELECT RAISE(ABORT,'cloud_file_id_conflict') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.files_json) file JOIN cloud_file_assets old
      ON old.account_id=NEW.account_id AND old.id=json_extract(file.value,'$.fileId'));
  SELECT RAISE(ABORT,'cloud_file_binding_conflict') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.files_json) file
    WHERE json_extract(file.value,'$.binding.mode')='existing' AND NOT EXISTS(
      SELECT 1 FROM cloud_entities e WHERE e.account_id=NEW.account_id
        AND e.entity_id=json_extract(file.value,'$.binding.entityId')
        AND e.entity_type=json_extract(file.value,'$.entityType') AND e.tombstone=0));
  -- Existing final/archive files must be importable once. Their metadata and
  -- entity snapshots are not modified; later replacement is a separate revision.
  SELECT RAISE(ABORT,'cloud_file_history_conflict') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.files_json) file JOIN cloud_entities e
      ON e.account_id=NEW.account_id AND e.entity_id=json_extract(file.value,'$.binding.entityId')
    JOIN cloud_file_assets old ON old.account_id=e.account_id AND old.entity_id=e.entity_id
      AND old.role=json_extract(file.value,'$.role') AND old.binding_state='bound'
    WHERE e.finalized=1 OR COALESCE(json_extract(e.payload_json,'$.row.is_archived.value'),0)=1);
END;
CREATE TRIGGER cloud_file_reservation_apply AFTER INSERT ON cloud_file_reservations BEGIN
  INSERT INTO cloud_file_blobs(account_id,id,sha256,size,object_key)
    SELECT NEW.account_id,json_extract(value,'$.blobCandidate'),json_extract(value,'$.sha256'),
      json_extract(value,'$.size'),json_extract(value,'$.objectKeyCandidate')
    FROM json_each(NEW.files_json) WHERE 1
    ON CONFLICT(account_id,sha256,size) DO NOTHING;
  INSERT INTO cloud_file_assets(account_id,id,blob_id,role,entity_type,entity_id,binding_state,mime_type,sha256,size)
    SELECT NEW.account_id,json_extract(file.value,'$.fileId'),blob.id,
      json_extract(file.value,'$.role'),json_extract(file.value,'$.entityType'),
      json_extract(file.value,'$.binding.entityId'),
      CASE json_extract(file.value,'$.binding.mode') WHEN 'existing' THEN 'bound' ELSE 'staged' END,
      json_extract(file.value,'$.mimeType'),blob.sha256,blob.size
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

CREATE TRIGGER cloud_file_publish_guard BEFORE UPDATE ON cloud_file_assets
WHEN NEW.status='available'
BEGIN
  SELECT RAISE(ABORT,'cloud_file_not_verified') WHERE NEW.binding_state!='bound' OR NOT EXISTS(
    SELECT 1 FROM cloud_file_blobs b WHERE b.account_id=NEW.account_id AND b.id=NEW.blob_id
      AND b.status='verified' AND b.verified_at IS NOT NULL AND b.sha256=NEW.sha256 AND b.size=NEW.size);
  SELECT RAISE(ABORT,'cloud_file_binding_conflict') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_entities e WHERE e.account_id=NEW.account_id AND e.entity_id=NEW.entity_id
      AND e.entity_type=NEW.entity_type AND e.tombstone=0);
END;

CREATE TRIGGER cloud_file_history_immutable BEFORE UPDATE ON cloud_file_assets
WHEN OLD.binding_state='bound' AND EXISTS(
  SELECT 1 FROM cloud_entities e WHERE e.account_id=OLD.account_id AND e.entity_id=OLD.entity_id
    AND (e.finalized=1 OR COALESCE(json_extract(e.payload_json,'$.row.is_archived.value'),0)=1))
BEGIN
  SELECT RAISE(ABORT,'cloud_file_history_conflict') WHERE NEW.id IS NOT OLD.id
    OR NEW.account_id IS NOT OLD.account_id OR NEW.blob_id IS NOT OLD.blob_id
    OR NEW.role IS NOT OLD.role OR NEW.entity_type IS NOT OLD.entity_type
    OR NEW.entity_id IS NOT OLD.entity_id OR NEW.binding_state IS NOT OLD.binding_state
    OR NEW.mime_type IS NOT OLD.mime_type OR NEW.sha256 IS NOT OLD.sha256 OR NEW.size IS NOT OLD.size;
END;
