import { ApiError, fail } from "../domain/protocol.js";

export class D1FileTransfers {
  constructor(database) { this.database=database; }
  async metadata(accountId,fileId) {
    return this.database.prepare("SELECT f.*,b.object_key FROM cloud_file_assets f JOIN cloud_file_blobs b ON b.account_id=f.account_id AND b.id=f.blob_id WHERE f.account_id=? AND f.id=? AND f.status!='deleted'").bind(accountId,fileId).first();
  }
  async begin(accountId,file,uploadId) {
    const token=crypto.randomUUID(),tempKey=`_tmp/${accountId}/${crypto.randomUUID()}`;
    try {
      const results=await this.database.batch([
        this.database.prepare("UPDATE cloud_file_uploads SET status='expired',updated_at=unixepoch()*1000 WHERE account_id=? AND blob_id=? AND status='active' AND lease_until<=unixepoch()*1000").bind(accountId,file.blob_id),
        this.database.prepare("INSERT INTO cloud_file_uploads(account_id,id,file_id,blob_id,lease_token,temp_key,status,lease_until) VALUES(?,?,?,?,?,?,'active',unixepoch()*1000+60000) ON CONFLICT(account_id,id) DO UPDATE SET lease_token=excluded.lease_token,temp_key=excluded.temp_key,status='active',lease_until=excluded.lease_until,updated_at=unixepoch()*1000 WHERE cloud_file_uploads.status IN('failed','expired') AND cloud_file_uploads.file_id=excluded.file_id AND cloud_file_uploads.blob_id=excluded.blob_id")
          .bind(accountId,uploadId,file.id,file.blob_id,token,tempKey),
        this.database.prepare("SELECT * FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(accountId,uploadId),
      ]);
      const row=results[2].results[0];
      // The SQL BEFORE INSERT trigger already rejects cross-file ID reuse;
      // keep the CAS predicate and replay postcondition explicit as well.
      if(!row||row.file_id!==file.id||row.blob_id!==file.blob_id)fail(409,"upload_conflict");
      if(row.status==='completed')return {...row,replay:true};
      if(row.lease_token!==token)fail(409,"upload_busy");
      return row;
    } catch(error) {
      if(error instanceof ApiError)throw error;
      throw new ApiError(409,"upload_conflict");
    }
  }
  async assertLease(accountId,attempt) {
    const row=await this.database.prepare("SELECT id FROM cloud_file_uploads WHERE account_id=? AND id=? AND lease_token=? AND status='active' AND lease_until>unixepoch()*1000")
      .bind(accountId,attempt.id,attempt.lease_token).first();
    if(!row)fail(409,"upload_stale");
  }
  async finish(accountId,attempt) {
    try {
      const results=await this.database.batch([
        this.database.prepare("INSERT INTO cloud_file_upload_commits(account_id,upload_id,lease_token) VALUES(?,?,?) ON CONFLICT(account_id,upload_id) DO NOTHING").bind(accountId,attempt.id,attempt.lease_token),
        this.database.prepare("SELECT receipt_json FROM cloud_file_uploads WHERE account_id=? AND id=?").bind(accountId,attempt.id),
      ]);
      return JSON.parse(results[1].results[0].receipt_json);
    } catch {fail(409,"upload_publish_conflict");}
  }
  async fail(accountId,attempt) {
    await this.database.prepare("UPDATE cloud_file_uploads SET status='failed',updated_at=unixepoch()*1000 WHERE account_id=? AND id=? AND lease_token=? AND status='active'")
      .bind(accountId,attempt.id,attempt.lease_token).run();
  }
}
