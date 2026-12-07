-- Immutable purge jobs remain the source of the old key. Mutable claim state
-- records observations only; confirmed jobs are deliberately reclaimable.
CREATE VIEW cloud_generation_purge_eligible AS
 SELECT j.account_id,j.generation_id,j.blob_id,j.object_key
 FROM cloud_file_generation_purge_jobs j
 JOIN cloud_accounts c ON c.id=j.account_id AND c.is_active=1
 JOIN cloud_file_generations g ON g.account_id=j.account_id AND g.id=j.generation_id
  AND g.blob_id=j.blob_id AND g.object_key=j.object_key AND g.status='retired'
 JOIN cloud_file_blobs b ON b.account_id=j.account_id AND b.id=j.blob_id
 WHERE b.current_generation_id IS NOT NULL AND b.current_generation_id!=j.generation_id
  AND instr(j.object_key,j.account_id||'/')=1
  AND NOT EXISTS(SELECT 1 FROM cloud_file_assets a
   WHERE a.account_id=j.account_id AND a.blob_id=j.blob_id AND a.generation_id=j.generation_id
    AND NOT((a.binding_state='staged' AND EXISTS(SELECT 1 FROM cloud_file_staging_expirations x
       WHERE x.account_id=a.account_id AND x.file_id=a.id))
     OR (a.binding_state='bound' AND a.status='deleted' AND a.deleted_at IS NOT NULL
      AND a.purge_after IS NOT NULL AND a.purge_after<=unixepoch()*1000)))
  AND NOT EXISTS(SELECT 1 FROM cloud_file_uploads u WHERE u.account_id=j.account_id
   AND u.blob_id=j.blob_id AND u.generation_id=j.generation_id
   AND u.status='active' AND u.lease_until>unixepoch()*1000);
CREATE TABLE cloud_file_generation_purge_claims (
 account_id TEXT NOT NULL,
 generation_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','claimed','confirmed')),
 claim_generation INTEGER NOT NULL DEFAULT 0 CHECK(claim_generation>=0),
 claim_token TEXT,
 claim_until INTEGER,
 confirmed_at INTEGER,
 updated_at INTEGER NOT NULL DEFAULT(unixepoch()*1000),
 PRIMARY KEY(account_id,generation_id),
 FOREIGN KEY(account_id,generation_id) REFERENCES cloud_file_generation_purge_jobs(account_id,generation_id),
 CHECK((status='claimed' AND claim_token IS NOT NULL AND claim_until IS NOT NULL)
  OR (status!='claimed' AND claim_token IS NULL AND claim_until IS NULL)),
 CHECK(status!='confirmed' OR confirmed_at IS NOT NULL)
);
CREATE TRIGGER cloud_purge_claim_initial BEFORE INSERT ON cloud_file_generation_purge_claims
WHEN NEW.status!='pending' OR NEW.claim_generation!=0 OR NEW.claim_token IS NOT NULL OR NEW.claim_until IS NOT NULL OR NEW.confirmed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'cloud_purge_claim_initial'); END;
CREATE TRIGGER cloud_purge_claim_identity BEFORE UPDATE ON cloud_file_generation_purge_claims
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.generation_id IS NOT OLD.generation_id
 OR NEW.claim_generation<OLD.claim_generation OR NEW.claim_generation>OLD.claim_generation+1
BEGIN SELECT RAISE(ABORT,'cloud_purge_claim_identity'); END;
CREATE TRIGGER cloud_purge_claim_acquire BEFORE UPDATE ON cloud_file_generation_purge_claims
WHEN NEW.status='claimed' AND (OLD.status!='claimed' OR NEW.claim_token IS NOT OLD.claim_token OR NEW.claim_generation!=OLD.claim_generation)
BEGIN
 SELECT RAISE(ABORT,'cloud_purge_claim_conflict') WHERE NEW.claim_generation!=OLD.claim_generation+1
  OR (OLD.status='claimed' AND OLD.claim_until>unixepoch()*1000)
  OR NOT EXISTS(SELECT 1 FROM cloud_generation_purge_eligible e WHERE e.account_id=NEW.account_id AND e.generation_id=NEW.generation_id);
END;
CREATE TRIGGER cloud_purge_claim_confirm BEFORE UPDATE ON cloud_file_generation_purge_claims
WHEN NEW.status='confirmed'
BEGIN
 SELECT RAISE(ABORT,'cloud_purge_claim_conflict') WHERE OLD.status!='claimed'
  OR NEW.claim_generation!=OLD.claim_generation OR OLD.claim_until<=unixepoch()*1000
  OR NOT EXISTS(SELECT 1 FROM cloud_generation_purge_eligible e WHERE e.account_id=NEW.account_id AND e.generation_id=NEW.generation_id);
END;
CREATE TRIGGER cloud_purge_claim_retained BEFORE DELETE ON cloud_file_generation_purge_claims
BEGIN SELECT RAISE(ABORT,'cloud_purge_claim_retained'); END;
