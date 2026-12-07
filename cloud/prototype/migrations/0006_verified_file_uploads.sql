CREATE TABLE cloud_file_uploads (
  account_id TEXT NOT NULL,
  id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  blob_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  temp_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN('active','completed','failed','expired')),
  lease_until INTEGER NOT NULL,
  receipt_json TEXT,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
  PRIMARY KEY(account_id,id),
  FOREIGN KEY(account_id,file_id) REFERENCES cloud_file_assets(account_id,id),
  FOREIGN KEY(account_id,blob_id) REFERENCES cloud_file_blobs(account_id,id)
);
CREATE UNIQUE INDEX cloud_file_upload_active ON cloud_file_uploads(account_id,blob_id) WHERE status='active';
CREATE TABLE cloud_file_upload_commits (
  account_id TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  PRIMARY KEY(account_id,upload_id),
  FOREIGN KEY(account_id,upload_id) REFERENCES cloud_file_uploads(account_id,id)
);
CREATE TRIGGER cloud_file_upload_validate BEFORE INSERT ON cloud_file_uploads BEGIN
  SELECT RAISE(ABORT,'cloud_upload_conflict') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_accounts WHERE id=NEW.account_id AND is_active=1);
  SELECT RAISE(ABORT,'cloud_upload_conflict') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_file_assets WHERE account_id=NEW.account_id AND id=NEW.file_id
      AND blob_id=NEW.blob_id AND status!='deleted');
  SELECT RAISE(ABORT,'cloud_upload_conflict') WHERE EXISTS(
    SELECT 1 FROM cloud_file_uploads WHERE account_id=NEW.account_id AND id=NEW.id
      AND (file_id!=NEW.file_id OR blob_id!=NEW.blob_id));
END;
CREATE TRIGGER cloud_file_upload_commit_replay BEFORE INSERT ON cloud_file_upload_commits BEGIN
  SELECT RAISE(ABORT,'cloud_upload_stale') WHERE EXISTS(
    SELECT 1 FROM cloud_file_upload_commits WHERE account_id=NEW.account_id AND upload_id=NEW.upload_id
      AND lease_token!=NEW.lease_token);
END;
CREATE TRIGGER cloud_file_upload_commit_validate BEFORE INSERT ON cloud_file_upload_commits
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_upload_commits WHERE account_id=NEW.account_id AND upload_id=NEW.upload_id)
BEGIN
  SELECT RAISE(ABORT,'cloud_upload_stale') WHERE NOT EXISTS(
    SELECT 1 FROM cloud_file_uploads u JOIN cloud_accounts a ON a.id=u.account_id AND a.is_active=1
      JOIN cloud_file_assets f ON f.account_id=u.account_id AND f.id=u.file_id AND f.blob_id=u.blob_id
    WHERE u.account_id=NEW.account_id AND u.id=NEW.upload_id AND u.lease_token=NEW.lease_token
      AND u.status='active' AND u.lease_until>unixepoch()*1000 AND f.status!='deleted');
END;
CREATE TRIGGER cloud_file_upload_commit_apply AFTER INSERT ON cloud_file_upload_commits BEGIN
  UPDATE cloud_file_blobs SET status='verified',verified_at=unixepoch()*1000,updated_at=unixepoch()*1000
    WHERE account_id=NEW.account_id AND id=(SELECT blob_id FROM cloud_file_uploads WHERE account_id=NEW.account_id AND id=NEW.upload_id);
  UPDATE cloud_file_assets SET status='available',updated_at=unixepoch()*1000
    WHERE account_id=NEW.account_id AND id=(SELECT file_id FROM cloud_file_uploads WHERE account_id=NEW.account_id AND id=NEW.upload_id)
      AND binding_state='bound';
  UPDATE cloud_file_uploads SET status='completed',updated_at=unixepoch()*1000,
    receipt_json=(SELECT json_object('uploadId',NEW.upload_id,'fileId',f.id,'status',f.status,'sha256',f.sha256,'size',f.size)
      FROM cloud_file_assets f WHERE f.account_id=NEW.account_id AND f.id=cloud_file_uploads.file_id)
    WHERE account_id=NEW.account_id AND id=NEW.upload_id;
END;
