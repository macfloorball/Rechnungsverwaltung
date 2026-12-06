import {ApiError} from '../domain/protocol.js';

export class D1StagingExpiry {
 constructor(database){this.database=database;}
 async expire(accountId,fileIds){
  try{
   const statements=fileIds.map(fileId=>this.database.prepare(`INSERT INTO cloud_file_staging_expirations(account_id,file_id,observed_revision,observed_activity)
    SELECT a.account_id,a.id,a.revision,a.staging_activity_at FROM cloud_file_assets a
    JOIN cloud_accounts c ON c.id=a.account_id AND c.is_active=1
    WHERE a.account_id=? AND a.id=? AND a.binding_state='staged' AND a.status='reserved'
     AND a.staging_activity_at<=unixepoch()*1000-604800000
     AND NOT EXISTS(SELECT 1 FROM cloud_file_uploads u WHERE u.account_id=a.account_id AND u.file_id=a.id AND u.status='active' AND u.lease_until>unixepoch()*1000)
    ON CONFLICT(account_id,file_id) DO NOTHING`).bind(accountId,fileId));
   statements.push(this.database.prepare(`SELECT file_id FROM cloud_file_staging_expirations WHERE account_id=? AND file_id IN (${fileIds.map(()=>'?').join(',')})`).bind(accountId,...fileIds));
   const results=await this.database.batch(statements),expired=new Set(results.at(-1).results.map(row=>row.file_id));
   return{expired:fileIds.filter(id=>expired.has(id)),skipped:fileIds.filter(id=>!expired.has(id))};
  }catch{throw new ApiError(503,'storage_unavailable');}
 }
}
