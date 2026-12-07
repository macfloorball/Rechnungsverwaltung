CREATE TABLE cloud_file_generation_rotations (
 account_id TEXT NOT NULL REFERENCES cloud_accounts(id),
 operation_id TEXT NOT NULL,
 blob_id TEXT NOT NULL,
 expected_generation_id TEXT NOT NULL,
 new_generation_id TEXT NOT NULL,
 new_object_key TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 receipt_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(receipt_json)),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,operation_id),
 FOREIGN KEY(account_id,blob_id) REFERENCES cloud_file_blobs(account_id,id)
);
CREATE TABLE cloud_file_generation_purge_jobs (
 account_id TEXT NOT NULL,
 generation_id TEXT NOT NULL,
 blob_id TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,
 created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,generation_id),
 FOREIGN KEY(account_id,generation_id) REFERENCES cloud_file_generations(account_id,id)
);
CREATE TRIGGER cloud_generation_no_revive BEFORE UPDATE ON cloud_file_generations
WHEN OLD.status='retired' AND NEW.status!='retired'
BEGIN SELECT RAISE(ABORT,'cloud_generation_retired'); END;
CREATE TRIGGER cloud_generation_job_immutable BEFORE UPDATE ON cloud_file_generation_purge_jobs
BEGIN SELECT RAISE(ABORT,'cloud_generation_job_immutable'); END;
CREATE TRIGGER cloud_generation_job_retained BEFORE DELETE ON cloud_file_generation_purge_jobs
BEGIN SELECT RAISE(ABORT,'cloud_generation_job_immutable'); END;
CREATE TRIGGER cloud_generation_job_validate BEFORE INSERT ON cloud_file_generation_purge_jobs
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_generations g WHERE g.account_id=NEW.account_id
 AND g.id=NEW.generation_id AND g.blob_id=NEW.blob_id AND g.object_key=NEW.object_key AND g.status='retired')
BEGIN SELECT RAISE(ABORT,'cloud_generation_job_identity'); END;
CREATE TRIGGER cloud_rotation_replay BEFORE INSERT ON cloud_file_generation_rotations BEGIN
 SELECT RAISE(ABORT,'cloud_rotation_replay_conflict') WHERE EXISTS(
  SELECT 1 FROM cloud_file_generation_rotations WHERE account_id=NEW.account_id
   AND operation_id=NEW.operation_id AND content_hash!=NEW.content_hash);
END;
CREATE TRIGGER cloud_rotation_validate BEFORE INSERT ON cloud_file_generation_rotations
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_generation_rotations WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_rotation_account_inactive') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
 SELECT RAISE(ABORT,'cloud_rotation_missing') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_blobs WHERE account_id=NEW.account_id AND id=NEW.blob_id);
 SELECT RAISE(ABORT,'cloud_rotation_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_blobs b JOIN cloud_file_generations g
   ON g.account_id=b.account_id AND g.blob_id=b.id AND g.id=b.current_generation_id
  WHERE b.account_id=NEW.account_id AND b.id=NEW.blob_id
   AND b.current_generation_id=NEW.expected_generation_id AND g.status!='retired');
 -- All references are protected unless explicitly and irreversibly terminal.
 SELECT RAISE(ABORT,'cloud_rotation_references') WHERE EXISTS(
  SELECT 1 FROM cloud_file_assets a WHERE a.account_id=NEW.account_id AND a.blob_id=NEW.blob_id
   AND a.generation_id=NEW.expected_generation_id AND NOT(
    (a.binding_state='staged' AND EXISTS(SELECT 1 FROM cloud_file_staging_expirations x
      WHERE x.account_id=a.account_id AND x.file_id=a.id))
    OR (a.binding_state='bound' AND a.status='deleted' AND a.deleted_at IS NOT NULL
     AND a.purge_after IS NOT NULL AND a.purge_after<=unixepoch()*1000)));
 SELECT RAISE(ABORT,'cloud_rotation_active_upload') WHERE EXISTS(
  SELECT 1 FROM cloud_file_uploads u WHERE u.account_id=NEW.account_id AND u.blob_id=NEW.blob_id
   AND u.generation_id=NEW.expected_generation_id AND u.status='active' AND u.lease_until>unixepoch()*1000);
END;
CREATE TRIGGER cloud_rotation_apply AFTER INSERT ON cloud_file_generation_rotations BEGIN
 INSERT INTO cloud_file_generations(account_id,id,blob_id,object_key)
  VALUES(NEW.account_id,NEW.new_generation_id,NEW.blob_id,NEW.new_object_key);
 UPDATE cloud_file_generations SET status='retired',updated_at=NEW.created_at
  WHERE account_id=NEW.account_id AND blob_id=NEW.blob_id AND id=NEW.expected_generation_id;
 UPDATE cloud_file_blobs SET current_generation_id=NEW.new_generation_id
  WHERE account_id=NEW.account_id AND id=NEW.blob_id AND current_generation_id=NEW.expected_generation_id;
 INSERT INTO cloud_file_generation_purge_jobs(account_id,generation_id,blob_id,object_key)
  SELECT account_id,id,blob_id,object_key FROM cloud_file_generations
   WHERE account_id=NEW.account_id AND id=NEW.expected_generation_id;
 UPDATE cloud_file_generation_rotations SET receipt_json=json_object('operationId',NEW.operation_id,
  'blobId',NEW.blob_id,'oldGenerationId',NEW.expected_generation_id,
  'newGenerationId',NEW.new_generation_id,'status','prepared')
 WHERE account_id=NEW.account_id AND operation_id=NEW.operation_id;
END;
