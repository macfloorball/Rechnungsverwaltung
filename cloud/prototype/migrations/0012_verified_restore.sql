-- Existing action receipts are historical values and remain byte-for-byte.
ALTER TABLE cloud_file_actions ADD COLUMN checked_generation_id TEXT;
ALTER TABLE cloud_file_actions ADD COLUMN checked_blob_id TEXT;
ALTER TABLE cloud_file_actions ADD COLUMN checked_sha256 TEXT;
ALTER TABLE cloud_file_actions ADD COLUMN checked_size INTEGER;
ALTER TABLE cloud_file_actions ADD COLUMN checked_mime_type TEXT;
ALTER TABLE cloud_file_actions ADD COLUMN checked_role TEXT;
ALTER TABLE cloud_file_actions ADD COLUMN checked_entity_type TEXT;
CREATE TRIGGER cloud_file_restore_proof BEFORE INSERT ON cloud_file_actions
WHEN NEW.action='restore' AND NOT EXISTS(
 SELECT 1 FROM cloud_file_actions WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_file_restore_proof') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_assets a JOIN cloud_file_generations g
   ON g.account_id=a.account_id AND g.blob_id=a.blob_id AND g.id=a.generation_id
  WHERE a.account_id=NEW.account_id AND a.id=NEW.file_id
   AND a.status='deleted' AND a.revision=NEW.expected_revision
   AND a.generation_id=NEW.checked_generation_id AND a.blob_id=NEW.checked_blob_id
   AND a.sha256=NEW.checked_sha256 AND a.size=NEW.checked_size
   AND a.mime_type=NEW.checked_mime_type AND a.role=NEW.checked_role
   AND a.entity_type=NEW.checked_entity_type AND g.status='verified' AND g.verified_at IS NOT NULL);
END;
