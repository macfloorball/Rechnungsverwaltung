-- Logical trash only. Canonical objects and shared blob metadata are untouched.
ALTER TABLE cloud_file_assets ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0);
CREATE TABLE cloud_file_actions (
 account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
 operation_id TEXT NOT NULL,
 file_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN('trash','restore')),
 expected_revision INTEGER NOT NULL CHECK(expected_revision>=0),
 content_hash TEXT NOT NULL,
 receipt_json TEXT NOT NULL DEFAULT '{}',
 created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,operation_id),
 FOREIGN KEY(account_id,file_id) REFERENCES cloud_file_assets(account_id,id)
);
CREATE TRIGGER cloud_file_action_replay BEFORE INSERT ON cloud_file_actions BEGIN
 SELECT RAISE(ABORT,'cloud_file_action_replay') WHERE EXISTS(
  SELECT 1 FROM cloud_file_actions WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id AND content_hash!=NEW.content_hash);
END;
CREATE TRIGGER cloud_file_action_validate BEFORE INSERT ON cloud_file_actions
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_actions WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_file_missing') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_assets WHERE account_id=NEW.account_id AND id=NEW.file_id);
 SELECT RAISE(ABORT,'cloud_file_account_inactive') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
 SELECT RAISE(ABORT,'cloud_file_action_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_assets a JOIN cloud_entities e ON e.account_id=a.account_id AND e.entity_id=a.entity_id AND e.entity_type=a.entity_type
  WHERE a.account_id=NEW.account_id AND a.id=NEW.file_id AND a.revision=NEW.expected_revision
   AND a.binding_state='bound' AND e.tombstone=0
   -- Separate historical deletion is authorised for PDF only.
   AND (a.role='invoice_pdf' OR (a.role IN('profile_logo','profile_signature')
    AND e.finalized=0 AND COALESCE(json_extract(e.payload_json,'$.row.is_archived.value'),0)=0))
   -- Trash changes visibility only, including historical invoice PDFs.
   -- Existing metadata and immutable canonical bytes remain untouched.
   AND ((NEW.action='trash' AND a.status='available') OR
    (NEW.action='restore' AND a.status='deleted' AND a.purge_after>unixepoch()*1000)));
END;
CREATE TRIGGER cloud_file_action_apply AFTER INSERT ON cloud_file_actions BEGIN
 UPDATE cloud_file_assets SET
  status=CASE NEW.action WHEN 'trash' THEN 'deleted' ELSE 'available' END,
  deleted_at=CASE NEW.action WHEN 'trash' THEN NEW.created_at ELSE NULL END,
  purge_after=CASE NEW.action WHEN 'trash' THEN NEW.created_at+604800000 ELSE NULL END,
  revision=revision+1,updated_at=NEW.created_at
 WHERE account_id=NEW.account_id AND id=NEW.file_id AND revision=NEW.expected_revision;
 UPDATE cloud_file_actions SET receipt_json=(SELECT json_object('operationId',NEW.operation_id,
  'fileId',id,'action',NEW.action,'revision',revision,'status',status,'restoreUntil',purge_after)
  FROM cloud_file_assets WHERE account_id=NEW.account_id AND id=NEW.file_id)
 WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id;
END;
