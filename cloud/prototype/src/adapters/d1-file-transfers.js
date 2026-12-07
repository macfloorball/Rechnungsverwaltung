import { ApiError, fail } from "../domain/protocol.js";

export class D1FileTransfers {
  constructor(database) { this.database=database; }
  async metadata(accountId,fileId) {
    return this.database.prepare("SELECT f.*,g.object_key FROM cloud_file_assets f JOIN cloud_file_generations g ON g.account_id=f.account_id AND g.blob_id=f.blob_id AND g.id=f.generation_id WHERE f.account_id=? AND f.id=? AND f.status!='deleted'").bind(accountId,fileId).first();
  }
  async begin(accountId,file,uploadId) {
    const token=crypto.randomUUID(),tempKey=`_tmp/${accountId}/${crypto.randomUUID()}`;
    try {
      const results=await this.database.batch([
        this.database.prepare("UPDATE cloud_file_uploads SET status='expired',updated_at=unixepoch()*1000 WHERE account_id=? AND blob_id=? AND generation_id=? AND status='active' AND lease_until<=unixepoch()*1000").bind(accountId,file.blob_id,file.generation_id),
        this.database.prepare("INSERT INTO cloud_file_uploads(account_id,id,file_id,blob_id,generation_id,lease_token,temp_key,status,lease_until) VALUES(?,?,?,?,?,?,?,'active',unixepoch()*1000+60000) ON CONFLICT(account_id,id) DO UPDATE SET lease_token=excluded.lease_token,temp_key=excluded.temp_key,status='active',lease_until=excluded.lease_until,updated_at=unixepoch()*1000 WHERE cloud_file_uploads.status IN('failed','expired') AND cloud_file_uploads.file_id=excluded.file_id AND cloud_file_uploads.blob_id=excluded.blob_id AND cloud_file_uploads.generation_id=excluded.generation_id")
          .bind(accountId,uploadId,file.id,file.blob_id,file.generation_id,token,tempKey),
        this.database.prepare("SELECT * FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(accountId,uploadId),
      ]);
      const row=results[2].results[0];
      // The SQL BEFORE INSERT trigger already rejects cross-file ID reuse;
      // keep the CAS predicate and replay postcondition explicit as well.
      if(!row||row.file_id!==file.id||row.blob_id!==file.blob_id||row.generation_id!==file.generation_id)fail(409,"upload_conflict");
      if(row.status==='completed')return {...row,replay:true};
      if(row.lease_token!==token)fail(409,"upload_busy");
      return row;
    } catch(error) {
      if(error instanceof ApiError)throw error;
      throw new ApiError(409,"upload_conflict");
    }
  }
  async assertLease(accountId,attempt) {
    const row=await this.database.prepare("SELECT id FROM cloud_file_uploads WHERE account_id=? AND id=? AND lease_token=? AND generation_id=? AND status='active' AND lease_until>unixepoch()*1000 AND NOT EXISTS(SELECT 1 FROM cloud_file_staging_expirations x WHERE x.account_id=cloud_file_uploads.account_id AND x.file_id=cloud_file_uploads.file_id) AND EXISTS(SELECT 1 FROM cloud_file_generations g WHERE g.account_id=cloud_file_uploads.account_id AND g.blob_id=cloud_file_uploads.blob_id AND g.id=cloud_file_uploads.generation_id AND g.status!='retired')")
      .bind(accountId,attempt.id,attempt.lease_token,attempt.generation_id).first();
    if(!row)fail(409,"upload_stale");
  }
  async finish(accountId,attempt) {
    try {
      const results=await this.database.batch([
        this.database.prepare("INSERT INTO cloud_file_upload_commits(account_id,upload_id,lease_token,generation_id) VALUES(?,?,?,?) ON CONFLICT(account_id,upload_id) DO NOTHING").bind(accountId,attempt.id,attempt.lease_token,attempt.generation_id),
        this.database.prepare("SELECT receipt_json FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(accountId,attempt.id),
      ]);
      return JSON.parse(results[1].results[0].receipt_json);
    } catch {fail(409,"upload_publish_conflict");}
  }
  async fail(accountId,attempt) {
    await this.database.prepare("UPDATE cloud_file_uploads SET status='failed',updated_at=unixepoch()*1000 WHERE account_id=? AND id=? AND lease_token=? AND status='active'")
      .bind(accountId,attempt.id,attempt.lease_token).run();
  }
  async attemptHistory(accountId,fileId,uploadId,after=null,onlyToken=null) {
    const results=await this.database.batch([
      this.database.prepare("SELECT u.id FROM cloud_file_uploads u JOIN cloud_accounts a ON a.id=u.account_id AND a.is_active=1 WHERE u.account_id=? AND u.file_id=? AND u.id=?").bind(accountId,fileId,uploadId),
      this.database.prepare("SELECT h.* FROM cloud_file_upload_attempts h WHERE h.account_id=? AND h.file_id=? AND h.upload_id=? AND (? IS NULL OR h.lease_token>?) AND (? IS NULL OR h.lease_token=?) ORDER BY h.lease_token LIMIT 11")
        .bind(accountId,fileId,uploadId,after,after,onlyToken,onlyToken),
    ]);
    if(!results[0].results.length)fail(404,"not_found");
    return results[1].results;
  }
  async armCleanup(accountId,attempt) {
    await this.database.prepare("UPDATE cloud_file_upload_attempts SET cleanup_state='pending',cleanup_generation=cleanup_generation+1,cleanup_claim=NULL,cleanup_claim_until=NULL,cleanup_confirmed_at=NULL,updated_at=unixepoch()*1000 WHERE account_id=? AND lease_token=? AND upload_id=? AND temp_key=?")
      .bind(accountId,attempt.lease_token,attempt.id,attempt.temp_key).run();
  }
  async claimCleanup(accountId,history) {
    const claim=crypto.randomUUID();
    const result=await this.database.prepare("UPDATE cloud_file_upload_attempts SET cleanup_state='claimed',cleanup_generation=cleanup_generation+1,cleanup_claim=?,cleanup_claim_until=unixepoch()*1000+30000,updated_at=unixepoch()*1000 WHERE account_id=? AND lease_token=? AND (status!='active' OR lease_until<=unixepoch()*1000) AND (cleanup_state!='claimed' OR cleanup_claim_until<=unixepoch()*1000) AND EXISTS(SELECT 1 FROM cloud_accounts WHERE id=? AND is_active=1) RETURNING *")
      .bind(claim,accountId,history.lease_token,accountId).all();
    return result.results[0]??null;
  }
  async confirmCleanup(accountId,claimed) {
    const result=await this.database.prepare("UPDATE cloud_file_upload_attempts SET cleanup_state='confirmed',cleanup_confirmed_at=unixepoch()*1000,cleanup_claim=NULL,cleanup_claim_until=NULL,updated_at=unixepoch()*1000 WHERE account_id=? AND lease_token=? AND cleanup_generation=? AND cleanup_claim=? AND cleanup_state='claimed' RETURNING lease_token")
      .bind(accountId,claimed.lease_token,claimed.cleanup_generation,claimed.cleanup_claim).all();
    return result.results.length===1;
  }
  async releaseCleanup(accountId,claimed) {
    await this.database.prepare("UPDATE cloud_file_upload_attempts SET cleanup_state='pending',cleanup_claim=NULL,cleanup_claim_until=NULL,updated_at=unixepoch()*1000 WHERE account_id=? AND lease_token=? AND cleanup_generation=? AND cleanup_claim=? AND cleanup_state='claimed'")
      .bind(accountId,claimed.lease_token,claimed.cleanup_generation,claimed.cleanup_claim).run();
  }
}
