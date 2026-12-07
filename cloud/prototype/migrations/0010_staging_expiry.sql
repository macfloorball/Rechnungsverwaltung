ALTER TABLE cloud_file_assets ADD COLUMN staging_activity_at INTEGER;
-- Upload timestamps conservatively preserve legacy activity. Attempt-history
-- timestamps also change during cleanup and must not extend staging retention.
UPDATE cloud_file_assets SET staging_activity_at=max(created_at,updated_at,
 COALESCE((SELECT max(u.updated_at) FROM cloud_file_uploads u
  WHERE u.account_id=cloud_file_assets.account_id AND u.file_id=cloud_file_assets.id),0))
 WHERE binding_state='staged';
CREATE TABLE cloud_file_staging_expirations (
 account_id TEXT NOT NULL,
 file_id TEXT NOT NULL,
 observed_revision INTEGER NOT NULL,
 observed_activity INTEGER NOT NULL,
 expired_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,file_id),
 FOREIGN KEY(account_id,file_id) REFERENCES cloud_file_assets(account_id,id)
);
CREATE TRIGGER cloud_staging_expiry_validate BEFORE INSERT ON cloud_file_staging_expirations
WHEN NOT EXISTS(SELECT 1 FROM cloud_file_staging_expirations WHERE account_id=NEW.account_id AND file_id=NEW.file_id)
BEGIN
 SELECT RAISE(ABORT,'cloud_staging_expiry_conflict') WHERE NOT EXISTS(
  SELECT 1 FROM cloud_file_assets a JOIN cloud_accounts c ON c.id=a.account_id AND c.is_active=1
  WHERE a.account_id=NEW.account_id AND a.id=NEW.file_id AND a.binding_state='staged' AND a.status='reserved'
   AND a.revision=NEW.observed_revision AND a.staging_activity_at=NEW.observed_activity
   AND a.staging_activity_at<=unixepoch()*1000-604800000
   AND NOT EXISTS(SELECT 1 FROM cloud_file_uploads u WHERE u.account_id=a.account_id
    AND u.file_id=a.id AND u.status='active' AND u.lease_until>unixepoch()*1000));
END;
CREATE TRIGGER cloud_staging_expiry_apply AFTER INSERT ON cloud_file_staging_expirations BEGIN
 UPDATE cloud_file_assets SET revision=revision+1 WHERE account_id=NEW.account_id AND id=NEW.file_id;
END;
CREATE TRIGGER cloud_staging_expiry_immutable BEFORE UPDATE ON cloud_file_staging_expirations
BEGIN SELECT RAISE(ABORT,'cloud_staging_expiry_immutable'); END;
CREATE TRIGGER cloud_staging_expiry_retained BEFORE DELETE ON cloud_file_staging_expirations
BEGIN SELECT RAISE(ABORT,'cloud_staging_expiry_immutable'); END;
CREATE TRIGGER cloud_staging_activity_initial AFTER INSERT ON cloud_file_assets
WHEN NEW.binding_state='staged' BEGIN
 UPDATE cloud_file_assets SET staging_activity_at=unixepoch()*1000 WHERE account_id=NEW.account_id AND id=NEW.id;
END;
CREATE TRIGGER cloud_staging_upload_insert_guard BEFORE INSERT ON cloud_file_uploads BEGIN
 SELECT RAISE(ABORT,'cloud_staging_expired') WHERE EXISTS(
  SELECT 1 FROM cloud_file_staging_expirations WHERE account_id=NEW.account_id AND file_id=NEW.file_id);
END;
CREATE TRIGGER cloud_staging_upload_update_guard BEFORE UPDATE ON cloud_file_uploads
WHEN NEW.status IN('active','completed') BEGIN
 SELECT RAISE(ABORT,'cloud_staging_expired') WHERE EXISTS(
  SELECT 1 FROM cloud_file_staging_expirations WHERE account_id=NEW.account_id AND file_id=NEW.file_id);
END;
CREATE TRIGGER cloud_staging_activity_begin AFTER INSERT ON cloud_file_uploads
WHEN NEW.status='active' BEGIN
 UPDATE cloud_file_assets SET staging_activity_at=unixepoch()*1000
  WHERE account_id=NEW.account_id AND id=NEW.file_id AND binding_state='staged';
END;
CREATE TRIGGER cloud_staging_activity_retry AFTER UPDATE ON cloud_file_uploads
WHEN NEW.status='active' AND NEW.lease_token!=OLD.lease_token BEGIN
 UPDATE cloud_file_assets SET staging_activity_at=unixepoch()*1000
  WHERE account_id=NEW.account_id AND id=NEW.file_id AND binding_state='staged';
END;
CREATE TRIGGER cloud_staging_finish_guard BEFORE INSERT ON cloud_file_upload_commits BEGIN
 SELECT RAISE(ABORT,'cloud_staging_expired') WHERE EXISTS(
  SELECT 1 FROM cloud_file_uploads u JOIN cloud_file_staging_expirations x
   ON x.account_id=u.account_id AND x.file_id=u.file_id
  WHERE u.account_id=NEW.account_id AND u.id=NEW.upload_id);
END;
CREATE TRIGGER cloud_staging_activity_finish AFTER INSERT ON cloud_file_upload_commits BEGIN
 UPDATE cloud_file_assets SET staging_activity_at=unixepoch()*1000
 WHERE account_id=NEW.account_id AND binding_state='staged'
  AND id=(SELECT file_id FROM cloud_file_uploads WHERE account_id=NEW.account_id AND id=NEW.upload_id);
END;
CREATE TRIGGER cloud_staging_binding_guard BEFORE INSERT ON cloud_file_bindings BEGIN
 SELECT RAISE(ABORT,'cloud_staging_expired') WHERE EXISTS(
  SELECT 1 FROM cloud_file_staging_expirations WHERE account_id=NEW.account_id AND file_id=NEW.file_id);
END;
CREATE TRIGGER cloud_staging_asset_guard BEFORE UPDATE ON cloud_file_assets
WHEN EXISTS(SELECT 1 FROM cloud_file_staging_expirations WHERE account_id=OLD.account_id AND file_id=OLD.id)
 AND (NEW.binding_state='bound' OR NEW.status='available' OR NEW.staging_activity_at IS NOT OLD.staging_activity_at)
BEGIN SELECT RAISE(ABORT,'cloud_staging_expired'); END;
