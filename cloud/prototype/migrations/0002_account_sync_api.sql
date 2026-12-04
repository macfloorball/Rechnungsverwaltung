-- Local reference adapter only; never apply to desktop SQLite.
CREATE TABLE cloud_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  auth_subject TEXT NOT NULL UNIQUE REFERENCES "user"(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN(0,1))
);
CREATE TABLE cloud_heads (
  account_id TEXT PRIMARY KEY NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  cursor INTEGER NOT NULL DEFAULT 0 CHECK(cursor >= 0)
);
CREATE TABLE cloud_groups (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  operations_json TEXT NOT NULL CHECK(json_valid(operations_json)),
  cursor INTEGER NOT NULL DEFAULT 0,
  receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
  created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(account_id,group_id),
  UNIQUE(account_id,cursor)
);
CREATE TABLE cloud_entities (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  tombstone INTEGER NOT NULL CHECK(tombstone IN(0,1)),
  finalized INTEGER NOT NULL DEFAULT 0 CHECK(finalized IN(0,1)),
  payload_schema INTEGER NOT NULL CHECK(payload_schema=1),
  payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
  PRIMARY KEY(account_id,entity_id)
);
CREATE TABLE cloud_operations (
  account_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  PRIMARY KEY(account_id,operation_id),
  FOREIGN KEY(account_id,group_id) REFERENCES cloud_groups(account_id,group_id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,entity_id) REFERENCES cloud_entities(account_id,entity_id)
);
CREATE TABLE cloud_references (
  account_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  field TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  PRIMARY KEY(account_id,source_id,field),
  FOREIGN KEY(account_id,source_id) REFERENCES cloud_entities(account_id,entity_id),
  FOREIGN KEY(account_id,target_id) REFERENCES cloud_entities(account_id,entity_id)
);
CREATE INDEX cloud_references_target ON cloud_references(account_id,target_id);
CREATE TABLE cloud_files (
  id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size > 0 AND size <= 1048576),
  created_at TEXT NOT NULL,
  PRIMARY KEY(account_id,id)
);
CREATE TABLE cloud_rate_limits (
  account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(account_id,bucket,window)
);

-- BEFORE INSERT also runs on retries that later hit ON CONFLICT DO NOTHING.
-- An identical stored group skips all mutable-state checks; changed content
-- always fails. All checks execute under the same SQLite write transaction.
CREATE TRIGGER cloud_group_validate BEFORE INSERT ON cloud_groups BEGIN
  SELECT RAISE(ABORT,'cloud_account_inactive') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
  SELECT RAISE(ABORT,'cloud_replay_conflict') WHERE EXISTS(
    SELECT 1 FROM cloud_groups WHERE account_id=NEW.account_id AND group_id=NEW.group_id
      AND content_hash!=NEW.content_hash);
END;
CREATE TRIGGER cloud_new_group_validate BEFORE INSERT ON cloud_groups
WHEN NOT EXISTS(SELECT 1 FROM cloud_groups WHERE account_id=NEW.account_id AND group_id=NEW.group_id)
BEGIN
  SELECT RAISE(ABORT,'cloud_operation_reused') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.operations_json) op JOIN cloud_operations old
      ON old.account_id=NEW.account_id AND old.operation_id=json_extract(op.value,'$.operationId'));
  SELECT RAISE(ABORT,'cloud_version_conflict') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.operations_json) op LEFT JOIN cloud_entities e
      ON e.account_id=NEW.account_id AND e.entity_id=json_extract(op.value,'$.entityId')
    WHERE (e.entity_id IS NULL AND json_extract(op.value,'$.baseVersion')!=0)
      OR (e.entity_id IS NOT NULL AND (
        e.version!=json_extract(op.value,'$.baseVersion')
        OR e.entity_type!=json_extract(op.value,'$.entityType')
        OR (e.tombstone=1 AND json_extract(op.value,'$.operation')='upsert'))));
  SELECT RAISE(ABORT,'cloud_finalized_immutable') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.operations_json) op JOIN cloud_entities e
      ON e.account_id=NEW.account_id AND e.entity_id=json_extract(op.value,'$.entityId')
    WHERE e.finalized=1);
  -- New positions must not be appended to an already finalized invoice either.
  SELECT RAISE(ABORT,'cloud_finalized_immutable') WHERE EXISTS(
    SELECT 1 FROM json_each(NEW.operations_json) op JOIN cloud_entities invoice
      ON invoice.account_id=NEW.account_id
      AND invoice.entity_id=json_extract(op.value,'$.payload.references.invoice_id')
    WHERE json_extract(op.value,'$.entityType')='invoice_items' AND invoice.finalized=1);
END;

CREATE TRIGGER cloud_group_apply AFTER INSERT ON cloud_groups BEGIN
  INSERT INTO cloud_entities(account_id,entity_id,entity_type,version,tombstone,payload_schema,payload_json)
    SELECT NEW.account_id,json_extract(op.value,'$.entityId'),json_extract(op.value,'$.entityType'),
      json_extract(op.value,'$.baseVersion')+1,json_extract(op.value,'$.operation')='delete',1,
      CASE WHEN json_extract(op.value,'$.operation')='delete' THEN NULL ELSE json_extract(op.value,'$.payload') END
    FROM json_each(NEW.operations_json) op WHERE 1
    ON CONFLICT(account_id,entity_id) DO UPDATE SET
      version=excluded.version,tombstone=excluded.tombstone,payload_json=excluded.payload_json;

  DELETE FROM cloud_references WHERE account_id=NEW.account_id AND source_id IN(
    SELECT json_extract(value,'$.entityId') FROM json_each(NEW.operations_json));
  -- All entity rows now exist, including forward references in the same group.
  INSERT INTO cloud_references(account_id,source_id,field,target_id,target_type)
    SELECT NEW.account_id,json_extract(op.value,'$.entityId'),ref.key,ref.value,
      json_extract(op.value,'$.referenceTypes.' || ref.key)
    FROM json_each(NEW.operations_json) op,
      json_each(json_extract(op.value,'$.payload.references')) ref
    WHERE json_extract(op.value,'$.operation')='upsert' AND ref.value IS NOT NULL;
  -- This deliberately late check rolls back every earlier write on failure.
  SELECT RAISE(ABORT,'cloud_reference_conflict') WHERE EXISTS(
    SELECT 1 FROM cloud_references ref JOIN cloud_entities target
      ON target.account_id=ref.account_id AND target.entity_id=ref.target_id
    WHERE ref.account_id=NEW.account_id AND (target.tombstone=1 OR target.entity_type!=ref.target_type));
  SELECT RAISE(ABORT,'cloud_reference_conflict') WHERE EXISTS(
    SELECT 1 FROM cloud_references relation JOIN cloud_references source_profile
      ON source_profile.account_id=relation.account_id AND source_profile.source_id=relation.source_id
      AND source_profile.field='organization_id'
    JOIN cloud_references target_profile ON target_profile.account_id=relation.account_id
      AND target_profile.source_id=relation.target_id AND target_profile.field='organization_id'
    WHERE relation.account_id=NEW.account_id AND source_profile.target_id!=target_profile.target_id);

  UPDATE cloud_entities SET finalized=1 WHERE account_id=NEW.account_id
    AND entity_type='invoices' AND tombstone=0 AND json_extract(payload_json,'$.row.is_preview.value')=0;
  UPDATE cloud_entities SET finalized=1 WHERE account_id=NEW.account_id
    AND entity_type='invoice_items' AND tombstone=0 AND EXISTS(
      SELECT 1 FROM cloud_references ref JOIN cloud_entities invoice
        ON invoice.account_id=ref.account_id AND invoice.entity_id=ref.target_id
      WHERE ref.account_id=NEW.account_id AND ref.source_id=cloud_entities.entity_id
        AND ref.field='invoice_id' AND invoice.finalized=1);

  INSERT INTO cloud_operations(account_id,operation_id,group_id,entity_id,version)
    SELECT NEW.account_id,json_extract(value,'$.operationId'),NEW.group_id,
      json_extract(value,'$.entityId'),json_extract(value,'$.baseVersion')+1
    FROM json_each(NEW.operations_json);
  INSERT INTO cloud_heads(account_id,cursor) VALUES(NEW.account_id,1)
    ON CONFLICT(account_id) DO UPDATE SET cursor=cursor+1;
  UPDATE cloud_groups SET cursor=(SELECT cursor FROM cloud_heads WHERE account_id=NEW.account_id),
    receipt_json=json_object('groupId',NEW.group_id,
      'cursor',(SELECT cursor FROM cloud_heads WHERE account_id=NEW.account_id),
      'operations',json((SELECT json_group_array(json_object(
        'operationId',json_extract(value,'$.operationId'),
        'entityId',json_extract(value,'$.entityId'),
        'version',json_extract(value,'$.baseVersion')+1)) FROM json_each(NEW.operations_json))))
    WHERE account_id=NEW.account_id AND group_id=NEW.group_id;
END;
